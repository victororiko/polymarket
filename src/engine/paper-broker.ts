import { and, eq, gte, sql } from "drizzle-orm";

import { db } from "@/db/client";
import { engineState, fills, orders, trades } from "@/db/schema";
import type { StrategyConfig } from "@/domain/config";
import type { ExecutionFill, MarketCandidate, OutcomeBook, TradeIntent } from "@/domain/types";

import { applyFill, calculateTakerFee, calculateVwap, type AccountingTradeState } from "./accounting";
import type { Broker } from "./broker";

interface SimulatedLeg {
  leg: TradeIntent["legs"][number];
  fill: ExecutionFill;
}

function simulateOpenLeg(intent: TradeIntent, leg: TradeIntent["legs"][number], config: StrategyConfig): SimulatedLeg {
  const maximumPrice = leg.limitPrice * (1 + config.execution.maxSlippagePct);
  const executableLevels = leg.book.asks.filter((level) => level.price <= maximumPrice);
  const vwap = calculateVwap(
    executableLevels,
    intent.strategyType === "arbitrage" ? leg.quantity : leg.notional,
    intent.strategyType === "arbitrage" ? "quantity" : "notional",
  );
  if (vwap.filledQuantity <= 0) throw new Error(`No executable ${leg.outcome} liquidity within the slippage limit.`);
  if ((intent.strategyType === "arbitrage" || config.execution.partialFillPolicy === "all_or_none") && !vwap.fullyFilled) {
    throw new Error(`${leg.outcome} depth cannot fill the requested quantity atomically.`);
  }

  return {
    leg,
    fill: {
      id: crypto.randomUUID(),
      side: "buy",
      price: vwap.averagePrice,
      quantity: vwap.filledQuantity,
      notional: vwap.notional,
      fee: calculateTakerFee(vwap.filledQuantity, vwap.averagePrice, config.execution.mode === "paper" ? 0 : 0),
      filledAt: new Date(),
    },
  };
}

export class PaperBroker implements Broker {
  async open(intent: TradeIntent, market: MarketCandidate, config: StrategyConfig, opportunityId: string): Promise<string[]> {
    const simulated = intent.legs.map((leg) => simulateOpenLeg(intent, leg, config));
    for (const item of simulated) {
      item.fill.fee = calculateTakerFee(item.fill.quantity, item.fill.price, market.feeRate);
    }
    const totalDebit = simulated.reduce((sum, item) => sum + item.fill.notional + item.fill.fee, 0);
    const createdTradeIds: string[] = [];

    await db.transaction(async (transaction) => {
      const [debited] = await transaction
        .update(engineState)
        .set({ paperCash: sql`${engineState.paperCash} - ${totalDebit}`, updatedAt: new Date() })
        .where(and(eq(engineState.id, "primary"), gte(engineState.paperCash, totalDebit)))
        .returning({ id: engineState.id });
      if (!debited) throw new Error("Paper account has insufficient cash for the complete execution.");

      for (const { leg, fill } of simulated) {
        const tradeId = crypto.randomUUID();
        const orderId = crypto.randomUUID();
        createdTradeIds.push(tradeId);
        await transaction.insert(trades).values({
          id: tradeId,
          opportunityId,
          analysisId: intent.analysisId,
          conditionId: intent.conditionId,
          strategyType: intent.strategyType,
          mode: "paper",
          status: "open",
          outcome: leg.outcome,
          tokenId: leg.tokenId,
          quantity: fill.quantity,
          openQuantity: fill.quantity,
          averageEntryPrice: fill.price,
          entryNotional: fill.notional,
          fees: fill.fee,
          netRealizedPnl: -fill.fee,
          highestPrice: fill.price,
          entryConfidence: intent.confidence,
          openedAt: fill.filledAt,
        });
        await transaction.insert(orders).values({
          id: orderId,
          tradeId,
          conditionId: intent.conditionId,
          clientOrderId: crypto.randomUUID(),
          externalOrderId: `paper-${orderId}`,
          tokenId: leg.tokenId,
          outcome: leg.outcome,
          side: "buy",
          orderType: config.execution.orderType,
          status: "filled",
          mode: "paper",
          limitPrice: leg.limitPrice,
          requestedQuantity: leg.quantity,
          filledQuantity: fill.quantity,
          averageFillPrice: fill.price,
          feePaid: fill.fee,
          completedAt: fill.filledAt,
        });
        await transaction.insert(fills).values({
          id: fill.id,
          orderId,
          tradeId,
          externalFillId: `paper-${fill.id}`,
          side: fill.side,
          price: fill.price,
          quantity: fill.quantity,
          notional: fill.notional,
          fee: fill.fee,
          filledAt: fill.filledAt,
        });
      }

    });

    return createdTradeIds;
  }

  async close(tradeId: string, book: OutcomeBook, reason: string, config: StrategyConfig): Promise<void> {
    const trade = await db.query.trades.findFirst({ where: eq(trades.id, tradeId) });
    if (!trade || trade.status !== "open" || trade.openQuantity <= 0) return;
    const bestBid = book.bids[0]?.price;
    if (!bestBid) throw new Error("No bid liquidity is available to close the paper position.");
    const minimumPrice = bestBid * (1 - config.execution.maxSlippagePct);
    const vwap = calculateVwap(book.bids.filter((level) => level.price >= minimumPrice), trade.openQuantity, "quantity");
    if (vwap.filledQuantity <= 0) throw new Error("No closing quantity could be filled within the slippage limit.");
    const market = await db.query.markets.findFirst({ where: (table, { eq: equals }) => equals(table.conditionId, trade.conditionId) });
    const fill: ExecutionFill = {
      id: crypto.randomUUID(),
      side: "sell",
      price: vwap.averagePrice,
      quantity: vwap.filledQuantity,
      notional: vwap.notional,
      fee: calculateTakerFee(vwap.filledQuantity, vwap.averagePrice, market?.feeRate ?? 0),
      filledAt: new Date(),
    };
    const next = applyFill(
      {
        quantity: trade.quantity,
        openQuantity: trade.openQuantity,
        averageEntryPrice: trade.averageEntryPrice,
        averageExitPrice: trade.averageExitPrice ?? undefined,
        entryNotional: trade.entryNotional,
        exitNotional: trade.exitNotional,
        grossRealizedPnl: trade.grossRealizedPnl,
        fees: trade.fees,
        netRealizedPnl: trade.netRealizedPnl,
        status: "open",
      } satisfies AccountingTradeState,
      fill,
    );
    const orderId = crypto.randomUUID();

    await db.transaction(async (transaction) => {
      await transaction.insert(orders).values({
        id: orderId,
        tradeId,
        conditionId: trade.conditionId,
        clientOrderId: crypto.randomUUID(),
        externalOrderId: `paper-${orderId}`,
        tokenId: trade.tokenId!,
        outcome: trade.outcome,
        side: "sell",
        orderType: "FAK",
        status: "filled",
        mode: "paper",
        limitPrice: minimumPrice,
        requestedQuantity: trade.openQuantity,
        filledQuantity: fill.quantity,
        averageFillPrice: fill.price,
        feePaid: fill.fee,
        completedAt: fill.filledAt,
      });
      await transaction.insert(fills).values({
        id: fill.id,
        orderId,
        tradeId,
        externalFillId: `paper-${fill.id}`,
        side: "sell",
        price: fill.price,
        quantity: fill.quantity,
        notional: fill.notional,
        fee: fill.fee,
        filledAt: fill.filledAt,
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
          status: next.status,
          closeReason: next.status === "closed" ? reason : undefined,
          closedAt: next.status === "closed" ? fill.filledAt : undefined,
          updatedAt: fill.filledAt,
        })
        .where(eq(trades.id, tradeId));
      await transaction
        .update(engineState)
        .set({ paperCash: sql`${engineState.paperCash} + ${fill.notional - fill.fee}`, updatedAt: new Date() })
        .where(eq(engineState.id, "primary"));
    });
  }

  async reconcile() {
    await db
      .update(engineState)
      .set({ reconciliationOk: true, reconciliationCheckedAt: new Date(), reconciliationDrift: null, updatedAt: new Date() })
      .where(eq(engineState.id, "primary"));
  }
  async refreshBalance() {
    const state = await db.query.engineState.findFirst({ where: eq(engineState.id, "primary") });
    if (!state) throw new Error("Paper account state is unavailable.");
    return state.paperCash;
  }
  async heartbeat() {}
  async cancelAll() {}
}