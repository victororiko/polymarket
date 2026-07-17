import { and, desc, eq, gte, inArray, isNull, lt, or } from "drizzle-orm";

import { db } from "@/db/client";
import {
  activityLogs,
  configurations,
  cycleReports,
  engineState,
  equitySnapshots,
  markets,
  opportunities,
  trades,
} from "@/db/schema";
import { defaultStrategyConfig, strategyConfigSchema, type StrategyConfig } from "@/domain/config";
import type { RiskContext, TradeIntent } from "@/domain/types";

export async function getActiveConfig(): Promise<StrategyConfig> {
  const row = await db.query.configurations.findFirst({ where: eq(configurations.isActive, true) });
  // Merge stored settings over full defaults so configurations saved before newer
  // sections (settlement, alerts, promotion, reconciliation) were added still parse.
  const stored = (row?.settings ?? {}) as Record<string, unknown>;
  return strategyConfigSchema.parse({ ...defaultStrategyConfig, ...stored });
}

export async function ensureEngineState(config: StrategyConfig) {
  await db
    .insert(engineState)
    .values({ id: "primary", paperCash: config.execution.paperStartingBalance, mode: config.execution.mode })
    .onConflictDoNothing();
  return db.query.engineState.findFirst({ where: eq(engineState.id, "primary") });
}

export async function updateEngineState(values: Partial<typeof engineState.$inferInsert>) {
  await db
    .update(engineState)
    .set({ ...values, updatedAt: new Date() })
    .where(eq(engineState.id, "primary"));
}

export async function acquireCycleLease(leaseId: string, durationMs = 120_000) {
  const now = new Date();
  const [leased] = await db
    .update(engineState)
    .set({
      cycleLeaseId: leaseId,
      cycleLeaseUntil: new Date(now.getTime() + durationMs),
      updatedAt: now,
    })
    .where(
      and(
        eq(engineState.id, "primary"),
        or(
          isNull(engineState.cycleLeaseUntil),
          lt(engineState.cycleLeaseUntil, now),
          eq(engineState.cycleLeaseId, leaseId),
        ),
      ),
    )
    .returning({ id: engineState.id });
  return Boolean(leased);
}

export async function renewCycleLease(leaseId: string, durationMs = 120_000) {
  const now = new Date();
  const [renewed] = await db
    .update(engineState)
    .set({ cycleLeaseUntil: new Date(now.getTime() + durationMs), updatedAt: now })
    .where(and(eq(engineState.id, "primary"), eq(engineState.cycleLeaseId, leaseId)))
    .returning({ id: engineState.id });
  return Boolean(renewed);
}

export async function releaseCycleLease(leaseId: string) {
  await db
    .update(engineState)
    .set({ cycleLeaseId: null, cycleLeaseUntil: null, updatedAt: new Date() })
    .where(and(eq(engineState.id, "primary"), eq(engineState.cycleLeaseId, leaseId)));
}

export async function recordActivity(
  eventType: string,
  message: string,
  options: {
    level?: "debug" | "info" | "warn" | "error" | "critical";
    entityType?: string;
    entityId?: string;
    context?: Record<string, unknown>;
  } = {},
) {
  await db.insert(activityLogs).values({
    level: options.level ?? "info",
    eventType,
    message,
    entityType: options.entityType,
    entityId: options.entityId,
    context: options.context,
  });
}

export interface OpportunityEconomics {
  fairProbability?: number;
  marketProbability?: number;
  resolvesAt?: Date;
  capitalDurationDays?: number;
  annualizedEdge?: number;
  horizonBucket?: string;
}

export async function saveOpportunity(
  intent: TradeIntent,
  economics: OpportunityEconomics = {},
  executionMode: "autonomous" | "require_approval" = "autonomous",
) {
  const id = intent.id;
  await db.insert(opportunities).values({
    id,
    analysisId: intent.analysisId,
    conditionId: intent.conditionId,
    strategyType: intent.strategyType,
    status: "new",
    outcome: intent.strategyType === "arbitrage" ? "Complete set" : intent.legs[0].outcome,
    tokenId: intent.strategyType === "single" ? intent.legs[0].tokenId : undefined,
    confidence: intent.confidence,
    expectedEdge: intent.expectedEdge,
    entryPrice: intent.legs.reduce((total, leg) => total + leg.limitPrice, 0),
    suggestedAmount: intent.legs.reduce((total, leg) => total + leg.notional, 0),
    fairProbability: economics.fairProbability,
    marketProbability: economics.marketProbability,
    resolvesAt: economics.resolvesAt,
    capitalDurationDays: economics.capitalDurationDays,
    annualizedEdge: economics.annualizedEdge,
    horizonBucket: economics.horizonBucket,
    executionMode,
    expiresAt: new Date(intent.quoteCapturedAt.getTime() + 30_000),
    legs: intent.legs.map((leg) => ({
      tokenId: leg.tokenId,
      outcome: leg.outcome,
      side: leg.side,
      limitPrice: leg.limitPrice,
      quantity: leg.quantity,
      notional: leg.notional,
    })),
  });
  return id;
}

export async function setOpportunityStatus(
  id: string,
  status: "new" | "pending_approval" | "approved" | "rejected" | "executed" | "expired",
  options: { rejectionReason?: string; riskReasons?: string[]; decisionEnvelopeId?: string } = {},
) {
  await db
    .update(opportunities)
    .set({
      status,
      rejectionReason: options.rejectionReason,
      riskReasons: options.riskReasons ?? undefined,
      decisionEnvelopeId: options.decisionEnvelopeId ?? undefined,
      updatedAt: new Date(),
    })
    .where(eq(opportunities.id, id));
}

export interface WatchlistSets {
  excludes: Set<string>;
  pins: Set<string>;
}

export async function getWatchlistSets(): Promise<WatchlistSets> {
  const rows = await db.query.watchlist.findMany();
  return {
    excludes: new Set(rows.filter((row) => row.kind === "exclude").map((row) => row.conditionId)),
    pins: new Set(rows.filter((row) => row.kind === "pin").map((row) => row.conditionId)),
  };
}

export async function finalizeOpenedTrades(
  tradeIds: string[],
  fields: {
    resolvesAt?: Date;
    capitalDurationDays?: number;
    targetPrice?: number;
    stopLossPrice?: number;
    decisionEnvelopeId?: string;
  },
) {
  if (!tradeIds.length) return;
  await db
    .update(trades)
    .set({
      resolvesAt: fields.resolvesAt,
      capitalDurationDays: fields.capitalDurationDays,
      targetPrice: fields.targetPrice,
      stopLossPrice: fields.stopLossPrice,
      decisionEnvelopeId: fields.decisionEnvelopeId,
      updatedAt: new Date(),
    })
    .where(inArray(trades.id, tradeIds));
}

export async function recordCycleReport(report: typeof cycleReports.$inferInsert) {
  await db.insert(cycleReports).values(report);
}

function startOfUtcDay(now: Date) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function startOfUtcMonth(now: Date) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export async function buildRiskContext(
  intent: TradeIntent,
  config: StrategyConfig,
  now = new Date(),
): Promise<RiskContext> {
  const dayStart = startOfUtcDay(now);
  const monthStart = startOfUtcMonth(now);
  const [state, exposureRows, dailyRows, monthlyClosed, recentClosed, equityHistory] = await Promise.all([
    ensureEngineState(config),
    db
      .select({ trade: trades, market: markets })
      .from(trades)
      .innerJoin(markets, eq(trades.conditionId, markets.conditionId))
      .where(
        and(
          inArray(trades.status, ["pending", "open", "closing"]),
          eq(trades.mode, config.execution.mode),
        ),
      ),
    db.query.trades.findMany({
      where: and(eq(trades.mode, config.execution.mode), gte(trades.openedAt, dayStart)),
    }),
    db.query.trades.findMany({
      where: and(eq(trades.mode, config.execution.mode), eq(trades.status, "closed"), gte(trades.closedAt, monthStart)),
    }),
    db.query.trades.findMany({
      where: and(eq(trades.mode, config.execution.mode), eq(trades.status, "closed")),
      orderBy: [desc(trades.closedAt)],
      limit: config.risk.maxConsecutiveLosses + 1,
    }),
    db.query.equitySnapshots.findMany({
      where: eq(equitySnapshots.mode, config.execution.mode),
      orderBy: [equitySnapshots.capturedAt],
      limit: 10_000,
    }),
  ]);

  const dailyClosed = monthlyClosed.filter((trade) => trade.closedAt && trade.closedAt >= dayStart);
  const reservedExposure = (trade: typeof trades.$inferSelect) =>
    trade.reservedNotional + trade.openQuantity * trade.averageEntryPrice;
  const totalExposure = exposureRows.reduce((sum, row) => sum + reservedExposure(row.trade), 0);
  const targetMarket = exposureRows.filter((row) => row.trade.conditionId === intent.conditionId);
  const targetEvent = exposureRows.filter((row) => row.market.eventId && row.market.eventId === intent.eventId);
  const targetCategory = exposureRows.find((row) => row.trade.conditionId === intent.conditionId)?.market.category;
  const correlated = targetCategory ? exposureRows.filter((row) => row.market.category === targetCategory) : targetEvent;

  const intentNotional = intent.legs.reduce((sum, leg) => sum + leg.notional, 0);
  const intentMarket = await db.query.markets.findFirst({ where: eq(markets.conditionId, intent.conditionId) });
  const intentFactors = intentMarket?.factors ?? [];
  const factorTotals = new Map<string, number>();
  for (const row of exposureRows) {
    for (const factor of row.market.factors ?? []) {
      factorTotals.set(factor, (factorTotals.get(factor) ?? 0) + reservedExposure(row.trade));
    }
  }
  let factorExposure = 0;
  let scenarioFactor: string | undefined;
  for (const factor of intentFactors) {
    const projected = (factorTotals.get(factor) ?? 0) + intentNotional;
    if (projected > factorExposure) {
      factorExposure = projected;
      scenarioFactor = factor;
    }
  }

  const consecutiveLosses = recentClosed.findIndex((trade) => trade.netRealizedPnl >= 0);
  const actualConsecutiveLosses = consecutiveLosses === -1 ? recentClosed.length : consecutiveLosses;
  const lastLoss = recentClosed.find((trade) => trade.netRealizedPnl < 0);
  const uniqueDailyEntries = new Set(dailyRows.map((trade) => trade.opportunityId ?? trade.id));
  const entriesInMarket = new Set(
    dailyRows.filter((trade) => trade.conditionId === intent.conditionId).map((trade) => trade.opportunityId ?? trade.id),
  ).size;
  const cash = config.execution.mode === "live"
    ? (state?.liveCash ?? 0)
    : (state?.paperCash ?? config.execution.paperStartingBalance);
  const positionValue = exposureRows.reduce(
    (sum, row) => sum + row.trade.openQuantity * row.trade.averageEntryPrice + row.trade.unrealizedPnl,
    0,
  );
  const estimatedEquity = equityHistory.at(-1)?.equity ?? cash + positionValue;
  const pendingReservations = exposureRows.reduce((sum, row) => sum + row.trade.reservedNotional, 0);
  const accountDataFresh = config.execution.mode === "paper" || Boolean(
    state?.lastLiveBalanceAt &&
    now.getTime() - state.lastLiveBalanceAt.getTime() <= config.safety.staleMarketDataSeconds * 1_000,
  );
  const geoblockFresh = config.execution.mode === "paper" || Boolean(
    state?.geoblockCheckedAt &&
    now.getTime() - state.geoblockCheckedAt.getTime() <= config.safety.staleMarketDataSeconds * 1_000,
  );
  const peakEquity = Math.max(
    config.execution.mode === "paper" ? config.execution.paperStartingBalance : estimatedEquity,
    ...equityHistory.map((snapshot) => snapshot.equity),
  );

  return {
    now,
    mode: config.execution.mode,
    killSwitch: state?.killSwitch ?? false,
    geoblockAllowed: state?.geoblockAllowed ?? undefined,
    geoblockFresh,
    equity: estimatedEquity,
    availableCash: Math.max(0, cash - pendingReservations),
    accountDataFresh,
    drawdownPct: peakEquity > 0 ? Math.max(0, (peakEquity - estimatedEquity) / peakEquity) : 0,
    tradesToday: uniqueDailyEntries.size,
    dailyNotional: dailyRows.reduce(
      (sum, trade) => sum + trade.entryNotional + trade.reservedNotional,
      0,
    ),
    dailyPnl: dailyClosed.reduce((sum, trade) => sum + trade.netRealizedPnl, 0),
    monthlyPnl: monthlyClosed.reduce((sum, trade) => sum + trade.netRealizedPnl, 0),
    openPositions: exposureRows.length,
    totalExposure,
    marketExposure: targetMarket.reduce((sum, row) => sum + reservedExposure(row.trade), 0),
    eventExposure: targetEvent.reduce((sum, row) => sum + reservedExposure(row.trade), 0),
    correlatedExposure: correlated.reduce((sum, row) => sum + reservedExposure(row.trade), 0),
    factorExposure,
    scenarioFactor,
    entriesInMarket,
    consecutiveLosses: actualConsecutiveLosses,
    lastLossAt: lastLoss?.closedAt ?? undefined,
  };
}

export async function captureEquity(mode: "paper" | "live") {
  const [state, modeTrades] = await Promise.all([
    db.query.engineState.findFirst({ where: eq(engineState.id, "primary") }),
    db.query.trades.findMany({ where: eq(trades.mode, mode) }),
  ]);
  const open = modeTrades.filter((trade) => ["pending", "open", "closing"].includes(trade.status));
  const closed = modeTrades.filter((trade) => trade.status === "closed");
  const cash = mode === "paper" ? (state?.paperCash ?? 0) : (state?.liveCash ?? 0);
  const exposure = open.reduce((sum, trade) => sum + trade.openQuantity * trade.averageEntryPrice, 0);
  const unrealizedPnl = open.reduce((sum, trade) => sum + trade.unrealizedPnl, 0);
  const realizedPnl = closed.reduce((sum, trade) => sum + trade.netRealizedPnl, 0);
  const fees = modeTrades.reduce((sum, trade) => sum + trade.fees, 0);
  await db.insert(equitySnapshots).values({
    mode,
    cash,
    exposure,
    unrealizedPnl,
    realizedPnl,
    fees,
    equity: cash + exposure + unrealizedPnl,
  });
}