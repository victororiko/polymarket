import {
  AssetType,
  Chain,
  ClobClient,
  COLLATERAL_TOKEN_DECIMALS,
  OrderType,
  Side,
  SignatureTypeV2,
  type OpenOrder,
  type OrderResponse,
  type SignedOrder,
  type TickSize,
  type Trade as RemoteTrade,
} from "@polymarket/clob-client-v2";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { polygon } from "viem/chains";

import { db } from "@/db/client";
import { engineState, fills, markets, orders, trades } from "@/db/schema";
import type { StrategyConfig } from "@/domain/config";
import type { ExecutionFill, MarketCandidate, OutcomeBook, TradeIntent } from "@/domain/types";
import { getRuntimeEnv } from "@/lib/env";

import {
  applyFill,
  applyOrderFill,
  calculateTakerFee,
  calculateVwap,
  type AccountingTradeState,
} from "./accounting";
import type { Broker } from "./broker";
import {
  assertSupportedOrderVersion,
  getSignedOrderId,
  isRemoteFilled,
  isRemoteTerminalFailure,
  normalizeRemoteStatus,
  type SupportedOrderVersion,
} from "./live-order";

type LocalOrderStatus = "pending" | "live" | "partially_filled" | "filled" | "cancelled" | "rejected" | "failed";

interface ReservedOrder {
  tradeId: string;
  orderId: string;
  externalOrderId: string;
  signedOrder: SignedOrder;
  requestedQuantity: number;
  side: "buy" | "sell";
}

function tickSize(value: number): TickSize {
  const candidate = String(value) as TickSize;
  if (!["0.1", "0.01", "0.005", "0.0025", "0.001", "0.0001"].includes(candidate)) {
    throw new Error(`Unsupported tick size ${value}.`);
  }
  return candidate;
}

function responseStatus(response: OrderResponse): LocalOrderStatus {
  if (!response.success) return "rejected";
  const status = normalizeRemoteStatus(response.status);
  if (isRemoteTerminalFailure(status)) return status === "cancelled" || status === "canceled" ? "cancelled" : "rejected";
  if (isRemoteFilled(status)) return "pending";
  if (status === "live") return "live";
  return "pending";
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function recoveryDeadline(raw: Record<string, unknown> | null, submittedAt: Date) {
  const configured = typeof raw?.recoveryDeadlineAt === "string"
    ? new Date(raw.recoveryDeadlineAt)
    : undefined;
  return configured && !Number.isNaN(configured.getTime())
    ? configured
    : new Date(submittedAt.getTime() + 60_000);
}

function remoteMatch(orderId: string, remoteTrade: RemoteTrade) {
  return remoteTrade.taker_order_id === orderId ||
    remoteTrade.maker_orders.some((maker) => maker.order_id === orderId);
}

export class SafeLiveBroker implements Broker {
  private client?: ClobClient;
  private heartbeatId = "";

  private getClient() {
    if (this.client) return this.client;
    const env = getRuntimeEnv();
    if (
      !env.polymarketPrivateKey ||
      !env.polymarketApiKey ||
      !env.polymarketApiSecret ||
      !env.polymarketApiPassphrase ||
      !env.polymarketFunderAddress
    ) {
      throw new Error("Live trading credentials are incomplete.");
    }
    const account = privateKeyToAccount(env.polymarketPrivateKey as Hex);
    const signer = createWalletClient({ account, chain: polygon, transport: http() });
    this.client = new ClobClient({
      host: "https://clob.polymarket.com",
      chain: Chain.POLYGON,
      signer,
      creds: {
        key: env.polymarketApiKey,
        secret: env.polymarketApiSecret,
        passphrase: env.polymarketApiPassphrase,
      },
      signatureType: env.polymarketSignatureType as SignatureTypeV2,
      funderAddress: env.polymarketFunderAddress,
      useServerTime: true,
      retryOnError: true,
      throwOnError: true,
    });
    return this.client;
  }

  private async orderVersion(): Promise<SupportedOrderVersion> {
    const version = await this.getClient().getVersion();
    assertSupportedOrderVersion(version);
    return version;
  }

  private rawOrder(
    signedOrder: SignedOrder,
    version: SupportedOrderVersion,
    negRisk: boolean,
    recoveryTimeoutSeconds: number,
  ): Record<string, unknown> {
    return {
      signedOrder: signedOrder as unknown as Record<string, unknown>,
      orderVersion: version,
      negRisk,
      phase: "reserved",
      recoveryDeadlineAt: new Date(
        Date.now() + Math.max(30, recoveryTimeoutSeconds) * 1_000,
      ).toISOString(),
    };
  }

  private async reserveEntries(
    intent: TradeIntent,
    market: MarketCandidate,
    config: StrategyConfig,
    opportunityId: string,
  ): Promise<ReservedOrder[]> {
    const client = this.getClient();
    const version = await this.orderVersion();
    const options = {
      tickSize: tickSize(market.tickSize),
      negRisk: market.negRisk,
      version,
    };
    const prepared = await Promise.all(
      intent.legs.map(async (leg, index) => {
        const signedOrder = await client.createOrder(
          {
            tokenID: leg.tokenId,
            price: leg.limitPrice,
            size: leg.quantity,
            side: Side.BUY,
          },
          options,
        );
        const externalOrderId = getSignedOrderId(signedOrder, version, market.negRisk);
        const tradeId = crypto.randomUUID();
        const orderId = crypto.randomUUID();
        const worstNotional = leg.quantity * leg.limitPrice;
        const feeReserve = calculateTakerFee(leg.quantity, leg.limitPrice, market.feeRate);
        return {
          tradeId,
          orderId,
          externalOrderId,
          signedOrder,
          requestedQuantity: leg.quantity,
          side: "buy" as const,
          clientOrderId: `${opportunityId}:open:${index}`,
          leg,
          reservedNotional: worstNotional + feeReserve,
          raw: this.rawOrder(
            signedOrder,
            version,
            market.negRisk,
            config.execution.orderTimeoutSeconds,
          ),
        };
      }),
    );

    await db.transaction(async (transaction) => {
      for (const item of prepared) {
        await transaction.insert(trades).values({
          id: item.tradeId,
          opportunityId,
          analysisId: intent.analysisId,
          conditionId: intent.conditionId,
          strategyType: intent.strategyType,
          mode: "live",
          status: "pending",
          outcome: item.leg.outcome,
          tokenId: item.leg.tokenId,
          reservedNotional: item.reservedNotional,
          entryConfidence: intent.confidence,
        });
        await transaction.insert(orders).values({
          id: item.orderId,
          tradeId: item.tradeId,
          conditionId: intent.conditionId,
          externalOrderId: item.externalOrderId,
          clientOrderId: item.clientOrderId,
          tokenId: item.leg.tokenId,
          outcome: item.leg.outcome,
          side: "buy",
          orderType: OrderType.FOK,
          status: "pending",
          mode: "live",
          limitPrice: item.leg.limitPrice,
          requestedQuantity: item.leg.quantity,
          raw: item.raw,
        });
      }
    });

    return prepared.map(({ tradeId, orderId, externalOrderId, signedOrder, requestedQuantity, side }) => ({
      tradeId,
      orderId,
      externalOrderId,
      signedOrder,
      requestedQuantity,
      side,
    }));
  }

  private async setOrderResponse(orderId: string, response: OrderResponse) {
    const current = await db.query.orders.findFirst({ where: eq(orders.id, orderId) });
    await db
      .update(orders)
      .set({
        status: responseStatus(response),
        error: response.errorMsg || undefined,
        raw: {
          ...(current?.raw ?? {}),
          phase: "submitted",
          response: response as unknown as Record<string, unknown>,
        },
        updatedAt: new Date(),
      })
      .where(eq(orders.id, orderId));
  }

  private async markSubmissionUncertain(orderIds: string[], error: unknown) {
    for (const orderId of orderIds) {
      const current = await db.query.orders.findFirst({ where: eq(orders.id, orderId) });
      await db
        .update(orders)
        .set({
          error: `Submission outcome unknown: ${errorMessage(error)}`,
          raw: { ...(current?.raw ?? {}), phase: "submission_unknown" },
          updatedAt: new Date(),
        })
        .where(eq(orders.id, orderId));
    }
  }

  private async terminalizeOrder(
    orderId: string,
    status: Extract<LocalOrderStatus, "cancelled" | "rejected" | "failed">,
    error?: string,
  ) {
    await db.transaction(async (transaction) => {
      const existing = await transaction.query.orders.findFirst({ where: eq(orders.id, orderId) });
      if (!existing?.tradeId || existing.status === "filled") return;
      await transaction.execute(sql`select pg_advisory_xact_lock(hashtext(${existing.tradeId}))`);
      const [order, trade] = await Promise.all([
        transaction.query.orders.findFirst({ where: eq(orders.id, orderId) }),
        transaction.query.trades.findFirst({ where: eq(trades.id, existing.tradeId!) }),
      ]);
      if (!order || !trade || order.status === "filled") return;

      const tradeStatus = order.side === "buy"
        ? trade.openQuantity > 0 ? "open" : "failed"
        : trade.openQuantity > 0 ? "open" : "closed";
      await transaction
        .update(orders)
        .set({ status, error, completedAt: new Date(), updatedAt: new Date() })
        .where(eq(orders.id, order.id));
      await transaction
        .update(trades)
        .set({
          status: tradeStatus,
          reservedNotional: order.side === "buy" ? 0 : trade.reservedNotional,
          closedAt: tradeStatus === "closed" ? new Date() : trade.closedAt,
          updatedAt: new Date(),
        })
        .where(eq(trades.id, trade.id));
    });
  }

  private async handleResponse(reservation: ReservedOrder, response: OrderResponse) {
    await this.setOrderResponse(reservation.orderId, response);
    if (response.orderID && response.orderID.toLowerCase() !== reservation.externalOrderId.toLowerCase()) {
      try {
        await this.getClient().cancelOrder({ orderID: response.orderID });
        await this.terminalizeOrder(
          reservation.orderId,
          "failed",
          `Exchange returned unexpected order ID ${response.orderID}.`,
        );
      } catch (error) {
        await this.markSubmissionUncertain([reservation.orderId], error);
      }
      throw new Error("Exchange order identity did not match the signed EIP-712 payload.");
    }
    if (!response.success || isRemoteTerminalFailure(response.status)) {
      await this.terminalizeOrder(
        reservation.orderId,
        "rejected",
        response.errorMsg || `Exchange rejected order with status ${response.status}.`,
      );
    }
  }

  async open(
    intent: TradeIntent,
    market: MarketCandidate,
    config: StrategyConfig,
    opportunityId: string,
    assertCanSubmit?: () => Promise<void>,
  ): Promise<string[]> {
    if (config.execution.orderType !== "FOK" || config.execution.partialFillPolicy !== "all_or_none") {
      throw new Error("Live execution is restricted to FOK all-or-none orders.");
    }
    const reservations = await this.reserveEntries(intent, market, config, opportunityId);

    try {
      await assertCanSubmit?.();
    } catch (error) {
      for (const reservation of reservations) {
        await this.terminalizeOrder(reservation.orderId, "rejected", errorMessage(error));
      }
      throw error;
    }

    let responses: OrderResponse[];
    try {
      responses = reservations.length === 1
        ? [await this.getClient().postOrder(reservations[0].signedOrder, OrderType.FOK, false, true)]
        : await this.getClient().postOrders(
            reservations.map((reservation) => ({ order: reservation.signedOrder, orderType: OrderType.FOK })),
            false,
            true,
          );
    } catch (error) {
      await this.markSubmissionUncertain(reservations.map((item) => item.orderId), error);
      throw new Error(`Live submission outcome is unknown and remains reserved: ${errorMessage(error)}`);
    }

    for (const [index, reservation] of reservations.entries()) {
      const response = responses[index];
      if (!response) {
        await this.markSubmissionUncertain([reservation.orderId], "Missing exchange response.");
        continue;
      }
      await this.handleResponse(reservation, response);
    }
    await this.reconcile();
    await this.repairBrokenArbitrage(opportunityId, config);
    return reservations.map((reservation) => reservation.tradeId);
  }

  private async reserveClose(
    tradeId: string,
    book: OutcomeBook,
    reason: string,
    config: StrategyConfig,
  ): Promise<ReservedOrder | undefined> {
    const trade = await db.query.trades.findFirst({ where: eq(trades.id, tradeId) });
    if (!trade?.tokenId || trade.openQuantity <= 0 || !["open", "closing"].includes(trade.status)) return undefined;
    const market = await db.query.markets.findFirst({ where: eq(markets.conditionId, trade.conditionId) });
    if (!market) throw new Error("The trade's market metadata is unavailable.");
    const bestBid = book.bids[0]?.price;
    if (!bestBid) throw new Error("No executable bid is available for the live close.");
    const minimumPrice = bestBid * (1 - config.execution.maxSlippagePct);
    const depth = calculateVwap(
      book.bids.filter((level) => level.price >= minimumPrice),
      trade.openQuantity,
      "quantity",
    );
    if (!depth.fullyFilled) throw new Error("Visible bid depth cannot fill the live close atomically.");

    const version = await this.orderVersion();
    const signedOrder = await this.getClient().createOrder(
      {
        tokenID: trade.tokenId,
        price: depth.worstPrice,
        size: trade.openQuantity,
        side: Side.SELL,
      },
      { tickSize: tickSize(market.tickSize), negRisk: market.negRisk, version },
    );
    const externalOrderId = getSignedOrderId(signedOrder, version, market.negRisk);
    const orderId = crypto.randomUUID();

    await db.transaction(async (transaction) => {
      await transaction.execute(sql`select pg_advisory_xact_lock(hashtext(${tradeId}))`);
      const current = await transaction.query.trades.findFirst({ where: eq(trades.id, tradeId) });
      if (!current || current.openQuantity <= 0 || !["open", "closing"].includes(current.status)) {
        throw new Error("The live position is no longer available to close.");
      }
      const activeClose = await transaction.query.orders.findFirst({
        where: and(
          eq(orders.tradeId, tradeId),
          eq(orders.side, "sell"),
          inArray(orders.status, ["pending", "live", "partially_filled"]),
        ),
      });
      if (activeClose) throw new Error("A live close is already pending for this position.");
      await transaction.insert(orders).values({
        id: orderId,
        tradeId,
        conditionId: trade.conditionId,
        externalOrderId,
        clientOrderId: `${tradeId}:close:${current.openQuantity}`,
        tokenId: trade.tokenId!,
        outcome: trade.outcome,
        side: "sell",
        orderType: OrderType.FOK,
        status: "pending",
        mode: "live",
        limitPrice: depth.worstPrice,
        requestedQuantity: current.openQuantity,
        raw: {
          ...this.rawOrder(signedOrder, version, market.negRisk, config.execution.orderTimeoutSeconds),
          closeReason: reason,
        },
      });
      await transaction
        .update(trades)
        .set({ status: "closing", closeReason: reason, updatedAt: new Date() })
        .where(eq(trades.id, tradeId));
    });

    return {
      tradeId,
      orderId,
      externalOrderId,
      signedOrder,
      requestedQuantity: trade.openQuantity,
      side: "sell",
    };
  }

  async close(tradeId: string, book: OutcomeBook, reason: string, config: StrategyConfig): Promise<void> {
    const reservation = await this.reserveClose(tradeId, book, reason, config);
    if (!reservation) return;
    let response: OrderResponse;
    try {
      response = await this.getClient().postOrder(reservation.signedOrder, OrderType.FOK, false, true);
    } catch (error) {
      await this.markSubmissionUncertain([reservation.orderId], error);
      throw new Error(`Live close outcome is unknown and remains tracked: ${errorMessage(error)}`);
    }
    await this.handleResponse(reservation, response);
    await this.reconcile();
  }

  private async persistConfirmedFill(
    orderId: string,
    fill: ExecutionFill,
    raw: Record<string, unknown>,
  ) {
    const existing = await db.query.orders.findFirst({ where: eq(orders.id, orderId) });
    if (!existing?.tradeId || !fill.externalFillId) return;
    await db.transaction(async (transaction) => {
      await transaction.execute(sql`select pg_advisory_xact_lock(hashtext(${existing.tradeId!}))`);
      const [order, trade] = await Promise.all([
        transaction.query.orders.findFirst({ where: eq(orders.id, orderId) }),
        transaction.query.trades.findFirst({ where: eq(trades.id, existing.tradeId!) }),
      ]);
      if (!order || !trade) return;
      const inserted = await transaction
        .insert(fills)
        .values({
          id: fill.id,
          orderId: order.id,
          tradeId: trade.id,
          externalFillId: fill.externalFillId,
          side: fill.side,
          price: fill.price,
          quantity: fill.quantity,
          notional: fill.notional,
          fee: fill.fee,
          transactionHash: fill.transactionHash,
          filledAt: fill.filledAt,
          raw,
        })
        .onConflictDoNothing({ target: fills.externalFillId })
        .returning({ id: fills.id });
      if (!inserted.length) return;

      const nextOrder = applyOrderFill({
        requestedQuantity: order.requestedQuantity,
        filledQuantity: order.filledQuantity,
        averageFillPrice: order.averageFillPrice ?? undefined,
        feePaid: order.feePaid,
      }, fill);
      const nextTrade = applyFill({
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
      } satisfies AccountingTradeState, fill);
      const remainingReservation = order.side === "buy"
        ? nextOrder.status === "filled"
          ? 0
          : Math.max(0, trade.reservedNotional - fill.notional - fill.fee)
        : trade.reservedNotional;

      await transaction
        .update(orders)
        .set({
          filledQuantity: nextOrder.filledQuantity,
          averageFillPrice: nextOrder.averageFillPrice,
          feePaid: nextOrder.feePaid,
          status: nextOrder.status,
          completedAt: nextOrder.status === "filled" ? fill.filledAt : undefined,
          updatedAt: fill.filledAt,
        })
        .where(eq(orders.id, order.id));
      await transaction
        .update(trades)
        .set({
          quantity: nextTrade.quantity,
          openQuantity: nextTrade.openQuantity,
          averageEntryPrice: nextTrade.averageEntryPrice,
          averageExitPrice: nextTrade.averageExitPrice,
          reservedNotional: remainingReservation,
          entryNotional: nextTrade.entryNotional,
          exitNotional: nextTrade.exitNotional,
          grossRealizedPnl: nextTrade.grossRealizedPnl,
          fees: nextTrade.fees,
          netRealizedPnl: nextTrade.netRealizedPnl,
          highestPrice: order.side === "buy"
            ? Math.max(trade.highestPrice ?? 0, fill.price)
            : trade.highestPrice,
          status: nextTrade.status,
          closedAt: nextTrade.status === "closed" ? fill.filledAt : undefined,
          updatedAt: fill.filledAt,
        })
        .where(eq(trades.id, trade.id));
    });
  }

  private remoteFill(order: typeof orders.$inferSelect, remoteTrade: RemoteTrade, feeRate: number) {
    const makerMatch = remoteTrade.maker_orders.find((maker) => maker.order_id === order.externalOrderId);
    const quantity = Number(makerMatch?.matched_amount ?? remoteTrade.size);
    const price = Number(makerMatch?.price ?? remoteTrade.price);
    if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(price) || price <= 0) {
      throw new Error(`Invalid confirmed fill data for order ${order.externalOrderId}.`);
    }
    return {
      id: crypto.randomUUID(),
      externalFillId: `${remoteTrade.id}:${remoteTrade.bucket_index}:${order.externalOrderId}`,
      side: order.side,
      price,
      quantity,
      notional: quantity * price,
      fee: remoteTrade.trader_side === "TAKER" ? calculateTakerFee(quantity, price, feeRate) : 0,
      filledAt: new Date(Number(remoteTrade.match_time) * 1_000),
      transactionHash: remoteTrade.transaction_hash,
    } satisfies ExecutionFill;
  }

  async reconcile(): Promise<void> {
    const client = this.getClient();
    const activeOrders = await db.query.orders.findMany({
      where: and(
        eq(orders.mode, "live"),
        inArray(orders.status, ["pending", "live", "partially_filled"]),
      ),
    });
    const conditionIds = [...new Set(activeOrders.map((order) => order.conditionId))];
    for (const conditionId of conditionIds) {
      const [remoteTrades, openOrders, market] = await Promise.all([
        client.getTrades({ market: conditionId }, false),
        client.getOpenOrders({ market: conditionId }, false),
        db.query.markets.findFirst({ where: eq(markets.conditionId, conditionId) }),
      ]);
      for (const snapshot of activeOrders.filter((order) => order.conditionId === conditionId)) {
        if (!snapshot.externalOrderId) continue;
        const related = remoteTrades.filter((trade) => remoteMatch(snapshot.externalOrderId!, trade));
        for (const remoteTrade of related.filter((trade) => normalizeRemoteStatus(trade.status) === "confirmed")) {
          await this.persistConfirmedFill(
            snapshot.id,
            this.remoteFill(snapshot, remoteTrade, market?.feeRate ?? 0),
            remoteTrade as unknown as Record<string, unknown>,
          );
        }

        const current = await db.query.orders.findFirst({ where: eq(orders.id, snapshot.id) });
        if (!current || current.status === "filled") continue;
        const failedTrades = related.filter((trade) => normalizeRemoteStatus(trade.status) === "failed");
        const unresolvedTrades = related.filter((trade) =>
          !["confirmed", "failed"].includes(normalizeRemoteStatus(trade.status)),
        );
        if (failedTrades.length && !unresolvedTrades.length && !related.some((trade) => normalizeRemoteStatus(trade.status) === "confirmed")) {
          await this.terminalizeOrder(current.id, "failed", "All exchange trades failed settlement.");
          continue;
        }

        const resting = openOrders.find((order) => order.id === current.externalOrderId);
        if (resting) {
          await db.update(orders).set({ status: "live", updatedAt: new Date() }).where(eq(orders.id, current.id));
          try {
            const cancelled = await client.cancelOrder({ orderID: resting.id });
            const didCancel = Array.isArray(cancelled?.canceled) && cancelled.canceled.includes(resting.id);
            if (didCancel) await this.terminalizeOrder(current.id, "cancelled", "Unexpected resting FOK order was cancelled.");
          } catch {
            // Keep the reservation active until a later reconciliation confirms terminal state.
          }
          continue;
        }
        if (unresolvedTrades.length) continue;
        const externalOrderId = current.externalOrderId;
        if (!externalOrderId) continue;

        let remoteOrder: OpenOrder | undefined;
        try {
          remoteOrder = await client.getOrder(externalOrderId);
        } catch {
          remoteOrder = undefined;
        }
        if (remoteOrder && isRemoteTerminalFailure(remoteOrder.status)) {
          await this.terminalizeOrder(current.id, "cancelled", `Remote order is ${remoteOrder.status}.`);
          continue;
        }
        if (remoteOrder && isRemoteFilled(remoteOrder.status)) continue;
        if (Date.now() >= recoveryDeadline(current.raw, current.submittedAt).getTime()) {
          await this.terminalizeOrder(
            current.id,
            "cancelled",
            "FOK order is absent from the open book with no confirmed or pending trades after its recovery deadline.",
          );
        }
      }
    }
    await this.refreshReconciliation();
  }

  /**
   * Authoritative account reconciliation: detects remote open orders that are not
   * in the local ledger (orphans) and local orders stuck past their recovery
   * deadline, and records the drift so the cycle can freeze new live entries.
   */
  private async refreshReconciliation(): Promise<void> {
    try {
      const client = this.getClient();
      const localActive = await db.query.orders.findMany({
        where: and(eq(orders.mode, "live"), inArray(orders.status, ["pending", "live", "partially_filled"])),
      });
      const conditionIds = [...new Set(localActive.map((order) => order.conditionId))];
      const localExternal = new Set(localActive.map((order) => order.externalOrderId).filter(Boolean) as string[]);
      let orphanRemote = 0;
      for (const conditionId of conditionIds) {
        const open = await client.getOpenOrders({ market: conditionId }, false).catch(() => [] as OpenOrder[]);
        for (const remote of open) if (!localExternal.has(remote.id)) orphanRemote += 1;
      }
      const unresolvedLocal = localActive.filter(
        (order) => order.status === "pending" && Date.now() >= recoveryDeadline(order.raw, order.submittedAt).getTime(),
      ).length;
      const ok = orphanRemote === 0 && unresolvedLocal === 0;
      await db
        .update(engineState)
        .set({
          reconciliationOk: ok,
          reconciliationCheckedAt: new Date(),
          reconciliationDrift: { orphanRemote, unresolvedLocal },
          updatedAt: new Date(),
        })
        .where(eq(engineState.id, "primary"));
    } catch (error) {
      await db
        .update(engineState)
        .set({
          reconciliationOk: false,
          reconciliationCheckedAt: new Date(),
          reconciliationDrift: { error: error instanceof Error ? error.message : "reconciliation failed" },
          updatedAt: new Date(),
        })
        .where(eq(engineState.id, "primary"));
    }
  }

  private async repairBrokenArbitrage(opportunityId: string, config: StrategyConfig) {
    const legs = await db.query.trades.findMany({ where: eq(trades.opportunityId, opportunityId) });
    if (!legs.length || legs[0].strategyType !== "arbitrage") return;
    if (!legs.some((trade) => trade.status === "failed")) return;
    const market = await db.query.markets.findFirst({ where: eq(markets.conditionId, legs[0].conditionId) });
    if (!market) return;
    const candidate: MarketCandidate = {
      conditionId: market.conditionId,
      eventId: market.eventId ?? undefined,
      slug: market.slug,
      question: market.question,
      description: market.description ?? undefined,
      resolutionSource: market.resolutionSource ?? undefined,
      category: market.category ?? undefined,
      outcomes: market.outcomes,
      tokenIds: market.tokenIds,
      indicativePrices: [],
      liquidity: market.liquidity,
      volume24h: market.volume24h,
      endDate: market.endDate ?? undefined,
      negRisk: market.negRisk,
      tickSize: market.tickSize,
      feesEnabled: market.feesEnabled,
      feeRate: market.feeRate,
      raw: market.raw ?? {},
    };
    const { getMarketQuote } = await import("@/services/polymarket");
    const quote = await getMarketQuote(candidate);
    for (const trade of legs.filter((item) => item.status === "open" && item.openQuantity > 0)) {
      const book = quote.books.find((item) => item.tokenId === trade.tokenId);
      if (book) await this.close(trade.id, book, "arbitrage_leg_failure", config);
    }
  }

  async heartbeat() {
    const response = await this.getClient().postHeartbeat(this.heartbeatId);
    this.heartbeatId = response.heartbeat_id;
  }

  async refreshBalance() {
    const response = await this.getClient().getBalanceAllowance({ asset_type: AssetType.COLLATERAL });
    const balance = Number(response.balance) / 10 ** COLLATERAL_TOKEN_DECIMALS;
    if (!Number.isFinite(balance) || balance < 0) throw new Error("The CLOB returned an invalid collateral balance.");
    await db
      .update(engineState)
      .set({ liveCash: balance, lastLiveBalanceAt: new Date(), updatedAt: new Date() })
      .where(eq(engineState.id, "primary"));
    return balance;
  }

  async cancelAll() {
    await this.getClient().cancelAll();
  }
}