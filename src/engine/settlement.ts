import { and, eq, inArray, sql } from "drizzle-orm";

import { db } from "@/db/client";
import { engineState, fills, markets, orders, trades } from "@/db/schema";
import type { StrategyConfig } from "@/domain/config";
import type { ExecutionFill } from "@/domain/types";
import { fetchMarketByConditionId } from "@/services/polymarket";

import { applyFill, type AccountingTradeState } from "./accounting";
import { raiseAlert } from "./alerts";
import { recordActivity } from "./state";

function accountingState(trade: typeof trades.$inferSelect): AccountingTradeState {
  return {
    quantity: trade.quantity,
    openQuantity: trade.openQuantity,
    averageEntryPrice: trade.averageEntryPrice,
    averageExitPrice: trade.averageExitPrice ?? undefined,
    entryNotional: trade.entryNotional,
    exitNotional: trade.exitNotional,
    grossRealizedPnl: trade.grossRealizedPnl,
    fees: trade.fees,
    netRealizedPnl: trade.netRealizedPnl,
    status: trade.status === "closed" ? "closed" : "open",
  };
}

/**
 * Settles a resolved paper position by redeeming each open share for its terminal
 * value ($1 for the winning outcome, $0 otherwise), crediting simulated cash and
 * writing an auditable settlement order and fill.
 */
async function settlePaperTrade(
  trade: typeof trades.$inferSelect,
  payoutPrice: number,
  resolvedOutcome: string,
): Promise<number> {
  if (trade.openQuantity <= 0) return 0;
  const settledAt = new Date();
  const fill: ExecutionFill = {
    id: crypto.randomUUID(),
    side: "sell",
    price: payoutPrice,
    quantity: trade.openQuantity,
    notional: trade.openQuantity * payoutPrice,
    fee: 0,
    filledAt: settledAt,
  };
  const next = applyFill(accountingState(trade), fill);
  const settlementPnl = Number((next.netRealizedPnl - trade.netRealizedPnl).toFixed(8));
  const orderId = crypto.randomUUID();

  await db.transaction(async (transaction) => {
    await transaction.insert(orders).values({
      id: orderId,
      tradeId: trade.id,
      conditionId: trade.conditionId,
      clientOrderId: `${trade.id}:settle`,
      externalOrderId: `settle-${orderId}`,
      tokenId: trade.tokenId ?? trade.conditionId,
      outcome: trade.outcome,
      side: "sell",
      orderType: "settlement",
      status: "filled",
      mode: trade.mode,
      limitPrice: payoutPrice,
      requestedQuantity: trade.openQuantity,
      filledQuantity: fill.quantity,
      averageFillPrice: payoutPrice,
      completedAt: settledAt,
    });
    await transaction.insert(fills).values({
      id: fill.id,
      orderId,
      tradeId: trade.id,
      externalFillId: `settle-${fill.id}`,
      side: "sell",
      price: payoutPrice,
      quantity: fill.quantity,
      notional: fill.notional,
      fee: 0,
      filledAt: settledAt,
    });
    await transaction
      .update(trades)
      .set({
        openQuantity: next.openQuantity,
        averageExitPrice: next.averageExitPrice,
        exitNotional: next.exitNotional,
        grossRealizedPnl: next.grossRealizedPnl,
        fees: next.fees,
        netRealizedPnl: next.netRealizedPnl,
        settlementPnl,
        status: "closed",
        settlementStatus: "redeemed",
        resolvedOutcome,
        closeReason: payoutPrice >= 0.5 ? "settlement_win" : "settlement_loss",
        closedAt: settledAt,
        redeemedAt: settledAt,
        currentBid: payoutPrice,
        markedAt: settledAt,
        updatedAt: settledAt,
      })
      .where(eq(trades.id, trade.id));
    if (trade.mode === "paper") {
      await transaction
        .update(engineState)
        .set({ paperCash: sql`${engineState.paperCash} + ${fill.notional}`, updatedAt: settledAt })
        .where(eq(engineState.id, "primary"));
    }
  });

  return settlementPnl;
}

/**
 * Detects newly-resolved markets that hold live or simulated positions, records
 * the resolution contract outcome, settles paper positions to their terminal
 * payout, and marks live positions redeemable (raising an alert for redemption).
 */
export async function syncSettlements(config: StrategyConfig): Promise<void> {
  const openTrades = await db.query.trades.findMany({
    where: and(inArray(trades.status, ["open", "closing"]), eq(trades.mode, config.execution.mode)),
  });
  const conditionIds = [...new Set(openTrades.map((trade) => trade.conditionId))];
  let pendingSettlementValue = 0;

  for (const conditionId of conditionIds) {
    const market = await fetchMarketByConditionId(conditionId).catch(() => undefined);
    if (!market) continue;

    if (!market.isResolved) {
      if (config.settlement.trackTimeToResolution && market.endDate && market.endDate.getTime() < Date.now()) {
        await db
          .update(markets)
          .set({ settlementStatus: "proposed" })
          .where(and(eq(markets.conditionId, conditionId), eq(markets.settlementStatus, "trading")));
      }
      continue;
    }

    const resolvedOutcome = market.resolvedOutcome ?? "";
    const resolvedAt = new Date();
    await db
      .update(markets)
      .set({
        settlementStatus: "finalized",
        resolvedOutcome,
        resolvedProbability: 1,
        resolvedAt,
        finalizedAt: resolvedAt,
        closed: true,
        active: false,
      })
      .where(eq(markets.conditionId, conditionId));

    const positions = openTrades.filter((trade) => trade.conditionId === conditionId);
    for (const trade of positions) {
      const won = resolvedOutcome && trade.outcome.toLowerCase() === resolvedOutcome.toLowerCase();
      const payoutPrice = won ? 1 : 0;

      if (config.execution.mode === "paper" && config.settlement.settlePaperOnResolution) {
        const settlementPnl = await settlePaperTrade(trade, payoutPrice, resolvedOutcome);
        await recordActivity(
          "settlement.paper",
          `Settled ${trade.outcome} position in ${market.question} at $${payoutPrice.toFixed(2)}.`,
          { entityType: "trade", entityId: trade.id, context: { settlementPnl, resolvedOutcome } },
        );
      } else if (config.execution.mode === "live") {
        pendingSettlementValue += trade.openQuantity * payoutPrice;
        await db
          .update(trades)
          .set({ settlementStatus: "redeemable", resolvedOutcome, currentBid: payoutPrice, markedAt: resolvedAt, updatedAt: resolvedAt })
          .where(eq(trades.id, trade.id));
        await raiseAlert(config, {
          type: "settlement.redeemable",
          severity: "warning",
          title: "Position ready to redeem",
          message: `${trade.outcome} in ${market.question} resolved ${won ? "in favour" : "against"}; redeem ${trade.openQuantity.toFixed(2)} shares.`,
          dedupKey: `redeem:${trade.id}`,
          context: { tradeId: trade.id, conditionId, payoutPrice, resolvedOutcome },
        });
      }
    }
  }

  if (config.execution.mode === "live") {
    await db
      .update(engineState)
      .set({ pendingSettlementValue, updatedAt: new Date() })
      .where(eq(engineState.id, "primary"));
  }
}
