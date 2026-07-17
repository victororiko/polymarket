import { and, desc, eq, gte } from "drizzle-orm";

import { db } from "@/db/client";
import {
  activityLogs,
  alertEvents,
  analyses,
  configurations,
  cycleReports,
  engineState,
  equitySnapshots,
  markets,
  opportunities,
  trades,
  watchlist,
} from "@/db/schema";
import { getCapabilityStatus } from "@/lib/env";

import { computeCalibration, evaluatePromotion } from "@/engine/calibration";
import { getActiveConfig } from "@/engine/state";

function startOfUtcDay(now: Date) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function startOfUtcMonth(now: Date) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

function maximumDrawdown(points: Array<{ equity: number }>) {
  let peak = 0;
  let drawdown = 0;
  for (const point of points) {
    peak = Math.max(peak, point.equity);
    if (peak > 0) drawdown = Math.max(drawdown, (peak - point.equity) / peak);
  }
  return drawdown;
}

export async function getDashboardData() {
  const now = new Date();
  const dayStart = startOfUtcDay(now);
  const monthStart = startOfUtcMonth(now);
  const chartStart = new Date(dayStart.getTime() - 29 * 86_400_000);
  const config = await getActiveConfig();
  const mode = config.execution.mode;
  const [
    state,
    modeTrades,
    recentTradeRows,
    positionRows,
    opportunityRows,
    analysisRows,
    marketRows,
    logs,
    equityRows,
    profiles,
    calibration,
    promotion,
    cycleReportRows,
    alertRows,
    watchlistRows,
  ] = await Promise.all([
    db.query.engineState.findFirst({ where: eq(engineState.id, "primary") }),
    db.query.trades.findMany({ where: eq(trades.mode, mode) }),
    db
      .select({ trade: trades, market: markets })
      .from(trades)
      .innerJoin(markets, eq(trades.conditionId, markets.conditionId))
      .where(eq(trades.mode, mode))
      .orderBy(desc(trades.openedAt))
      .limit(75),
    db
      .select({ trade: trades, market: markets })
      .from(trades)
      .innerJoin(markets, eq(trades.conditionId, markets.conditionId))
      .where(and(eq(trades.mode, mode), eq(trades.status, "open")))
      .orderBy(desc(trades.openedAt)),
    db
      .select({ opportunity: opportunities, market: markets })
      .from(opportunities)
      .innerJoin(markets, eq(opportunities.conditionId, markets.conditionId))
      .orderBy(desc(opportunities.createdAt))
      .limit(60),
    db
      .select({ analysis: analyses, market: markets })
      .from(analyses)
      .innerJoin(markets, eq(analyses.conditionId, markets.conditionId))
      .orderBy(desc(analyses.createdAt))
      .limit(40),
    db.query.markets.findMany({ orderBy: [desc(markets.volume24h)], limit: 75 }),
    db.query.activityLogs.findMany({ orderBy: [desc(activityLogs.createdAt)], limit: 80 }),
    db.query.equitySnapshots.findMany({
      where: and(eq(equitySnapshots.mode, mode), gte(equitySnapshots.capturedAt, chartStart)),
      orderBy: [equitySnapshots.capturedAt],
      limit: 500,
    }),
    db.query.configurations.findMany({ orderBy: [desc(configurations.updatedAt)] }),
    computeCalibration(),
    evaluatePromotion(config),
    db.query.cycleReports.findMany({ orderBy: [desc(cycleReports.createdAt)], limit: 30 }),
    db.query.alertEvents.findMany({ orderBy: [desc(alertEvents.createdAt)], limit: 40 }),
    db.query.watchlist.findMany({ orderBy: [desc(watchlist.createdAt)] }),
  ]);

  const pendingApprovals = opportunityRows.filter(({ opportunity }) => opportunity.status === "pending_approval");
  const settlementCounts = modeTrades.reduce<Record<string, number>>((acc, trade) => {
    acc[trade.settlementStatus] = (acc[trade.settlementStatus] ?? 0) + 1;
    return acc;
  }, {});

  const closedTrades = modeTrades.filter((trade) => trade.status === "closed");
  const episodeMap = new Map<string, { pnl: number; confidence: number; legs: number; closedLegs: number }>();
  for (const trade of modeTrades) {
    const id = trade.opportunityId ?? trade.id;
    const episode = episodeMap.get(id) ?? { pnl: 0, confidence: trade.entryConfidence, legs: 0, closedLegs: 0 };
    episode.pnl += trade.status === "closed" ? trade.netRealizedPnl : 0;
    episode.legs += 1;
    episode.closedLegs += trade.status === "closed" ? 1 : 0;
    episodeMap.set(id, episode);
  }
  const episodes = [...episodeMap.values()];
  const closedEpisodes = episodes.filter((episode) => episode.closedLegs === episode.legs);
  const winningEpisodes = closedEpisodes.filter((episode) => episode.pnl > 0);
  const losingEpisodes = closedEpisodes.filter((episode) => episode.pnl < 0);
  const realizedPnl = closedTrades.reduce((sum, trade) => sum + trade.netRealizedPnl, 0);
  const unrealizedPnl = positionRows.reduce((sum, row) => sum + row.trade.unrealizedPnl, 0);
  const grossProfit = winningEpisodes.reduce((sum, episode) => sum + episode.pnl, 0);
  const grossLoss = Math.abs(losingEpisodes.reduce((sum, episode) => sum + episode.pnl, 0));
  const totalFees = modeTrades.reduce((sum, trade) => sum + trade.fees, 0);
  const todayTrades = modeTrades.filter((trade) => trade.openedAt >= dayStart);
  const todayClosed = closedTrades.filter((trade) => trade.closedAt && trade.closedAt >= dayStart);
  const monthClosed = closedTrades.filter((trade) => trade.closedAt && trade.closedAt >= monthStart);
  const currentExposure = positionRows.reduce(
    (sum, row) => sum + row.trade.openQuantity * row.trade.averageEntryPrice,
    0,
  );
  const latestEquity = equityRows.at(-1)?.equity ?? (state?.paperCash ?? config.execution.paperStartingBalance) + currentExposure + unrealizedPnl;
  const pnlByDate = new Map<string, number>();
  for (const trade of closedTrades.filter((item) => item.closedAt && item.closedAt >= chartStart)) {
    const key = trade.closedAt!.toISOString().slice(0, 10);
    pnlByDate.set(key, (pnlByDate.get(key) ?? 0) + trade.netRealizedPnl);
  }
  const dailyPnl = Array.from({ length: 30 }, (_, offset) => {
    const date = new Date(chartStart.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
    return { date, pnl: pnlByDate.get(date) ?? 0 };
  });
  const categoryMap = new Map<string, { pnl: number; trades: number; wins: number }>();
  for (const row of recentTradeRows.filter((item) => item.trade.status === "closed")) {
    const category = row.market.category ?? "Other";
    const current = categoryMap.get(category) ?? { pnl: 0, trades: 0, wins: 0 };
    current.pnl += row.trade.netRealizedPnl;
    current.trades += 1;
    current.wins += row.trade.netRealizedPnl > 0 ? 1 : 0;
    categoryMap.set(category, current);
  }
  const heartbeatAgeSeconds = state?.lastHeartbeatAt ? (now.getTime() - state.lastHeartbeatAt.getTime()) / 1_000 : null;

  return {
    generatedAt: now.toISOString(),
    capabilities: getCapabilityStatus(),
    engine: {
      status: state?.status ?? "stopped",
      desiredStatus: state?.desiredStatus ?? "stopped",
      mode,
      cycle: state?.cycle ?? 0,
      online: heartbeatAgeSeconds !== null && heartbeatAgeSeconds < Math.max(15, config.safety.heartbeatSeconds * 3),
      heartbeatAgeSeconds,
      lastHeartbeatAt: state?.lastHeartbeatAt?.toISOString() ?? null,
      lastScanAt: state?.lastScanAt?.toISOString() ?? null,
      lastError: state?.lastError ?? null,
      killSwitch: state?.killSwitch ?? false,
      geoblockAllowed: state?.geoblockAllowed ?? null,
      geoblockCountry: state?.geoblockCountry ?? null,
      processId: state?.processId ?? null,
      degradedMode: state?.degradedMode ?? false,
      aiCircuitState: state?.aiCircuitState ?? "closed",
      aiFailureStreak: state?.aiFailureStreak ?? 0,
      reconciliationOk: state?.reconciliationOk ?? true,
      reconciliationCheckedAt: state?.reconciliationCheckedAt?.toISOString() ?? null,
      reconciliationDrift: state?.reconciliationDrift ?? null,
      cycleFailureStreak: state?.cycleFailureStreak ?? 0,
      pendingSettlementValue: state?.pendingSettlementValue ?? 0,
      liveTokenValue: state?.liveTokenValue ?? null,
      approvalMode: config.execution.approvalMode,
    },
    kpis: {
      equity: latestEquity,
      cash: mode === "live" ? (state?.liveCash ?? 0) : (state?.paperCash ?? config.execution.paperStartingBalance),
      realizedPnl,
      unrealizedPnl,
      todayPnl: todayClosed.reduce((sum, trade) => sum + trade.netRealizedPnl, 0),
      monthPnl: monthClosed.reduce((sum, trade) => sum + trade.netRealizedPnl, 0),
      winRate: closedEpisodes.length ? winningEpisodes.length / closedEpisodes.length : 0,
      profitFactor: grossLoss ? grossProfit / grossLoss : grossProfit > 0 ? 99 : 0,
      totalFees,
      totalTrades: episodes.length,
      openPositions: positionRows.length,
      currentExposure,
      maxDrawdown: maximumDrawdown(equityRows),
      averageConfidence: episodes.length
        ? episodes.reduce((sum, episode) => sum + episode.confidence, 0) / episodes.length
        : 0,
    },
    risk: {
      tradesToday: new Set(todayTrades.map((trade) => trade.opportunityId ?? trade.id)).size,
      maxTradesPerDay: config.risk.maxTradesPerDay,
      dailyNotional: todayTrades.reduce((sum, trade) => sum + trade.entryNotional, 0),
      maxDailyNotional: config.risk.maxDailyNotional,
      exposure: currentExposure,
      maxExposure: config.risk.maxTotalExposure,
      dailyLossUsed: Math.max(0, -todayClosed.reduce((sum, trade) => sum + trade.netRealizedPnl, 0)),
      dailyLossLimit: config.risk.dailyLossLimit,
    },
    equitySeries: equityRows.map((row) => ({
      time: row.capturedAt.toISOString(),
      equity: row.equity,
      realized: row.realizedPnl,
      unrealized: row.unrealizedPnl,
    })),
    dailyPnl,
    positions: positionRows.map(({ trade, market }) => ({
      id: trade.id,
      market: market.question,
      slug: market.slug,
      outcome: trade.outcome,
      strategy: trade.strategyType,
      quantity: trade.openQuantity,
      entryPrice: trade.averageEntryPrice,
      currentBid: trade.currentBid,
      targetPrice: trade.targetPrice,
      stopLossPrice: trade.stopLossPrice,
      unrealizedPnl: trade.unrealizedPnl,
      confidence: trade.entryConfidence,
      settlementStatus: trade.settlementStatus,
      resolvesAt: trade.resolvesAt?.toISOString() ?? market.endDate?.toISOString() ?? null,
      capitalDurationDays: trade.capitalDurationDays,
      category: market.category ?? "Other",
      reservedNotional: trade.reservedNotional,
      decisionEnvelopeId: trade.decisionEnvelopeId,
      markedAt: trade.markedAt?.toISOString() ?? null,
      openedAt: trade.openedAt.toISOString(),
    })),
    trades: recentTradeRows.map(({ trade, market }) => ({
      id: trade.id,
      market: market.question,
      category: market.category ?? "Other",
      outcome: trade.outcome,
      strategy: trade.strategyType,
      status: trade.status,
      mode: trade.mode,
      quantity: trade.quantity,
      entryPrice: trade.averageEntryPrice,
      exitPrice: trade.averageExitPrice,
      realizedPnl: trade.netRealizedPnl,
      fees: trade.fees,
      closeReason: trade.closeReason,
      openedAt: trade.openedAt.toISOString(),
      closedAt: trade.closedAt?.toISOString() ?? null,
    })),
    opportunities: opportunityRows.map(({ opportunity, market }) => ({
      id: opportunity.id,
      market: market.question,
      category: market.category ?? "Other",
      strategy: opportunity.strategyType,
      status: opportunity.status,
      outcome: opportunity.outcome,
      confidence: opportunity.confidence,
      edge: opportunity.expectedEdge,
      price: opportunity.entryPrice,
      amount: opportunity.suggestedAmount,
      fairProbability: opportunity.fairProbability,
      marketProbability: opportunity.marketProbability,
      annualizedEdge: opportunity.annualizedEdge,
      horizonBucket: opportunity.horizonBucket,
      resolvesAt: opportunity.resolvesAt?.toISOString() ?? null,
      capitalDurationDays: opportunity.capitalDurationDays,
      executionMode: opportunity.executionMode,
      riskReasons: opportunity.riskReasons,
      decisionEnvelopeId: opportunity.decisionEnvelopeId,
      rejectionReason: opportunity.rejectionReason,
      createdAt: opportunity.createdAt.toISOString(),
    })),
    approvals: pendingApprovals.map(({ opportunity, market }) => ({
      id: opportunity.id,
      market: market.question,
      category: market.category ?? "Other",
      strategy: opportunity.strategyType,
      outcome: opportunity.outcome,
      confidence: opportunity.confidence,
      edge: opportunity.expectedEdge,
      annualizedEdge: opportunity.annualizedEdge,
      amount: opportunity.suggestedAmount,
      horizonBucket: opportunity.horizonBucket,
      resolvesAt: opportunity.resolvesAt?.toISOString() ?? null,
      createdAt: opportunity.createdAt.toISOString(),
    })),
    calibration,
    promotion,
    settlement: {
      counts: settlementCounts,
      pendingValue: state?.pendingSettlementValue ?? 0,
    },
    funnel: cycleReportRows.map((row) => ({
      cycle: row.cycle,
      discovered: row.discovered,
      horizonExcluded: row.horizonExcluded,
      liquidityExcluded: row.liquidityExcluded,
      categoryExcluded: row.categoryExcluded,
      watchlistExcluded: row.watchlistExcluded,
      quoteFailed: row.quoteFailed,
      analyzed: row.analyzed,
      analysisReused: row.analysisReused,
      opportunities: row.opportunities,
      pendingApproval: row.pendingApproval,
      rejected: row.rejected,
      executed: row.executed,
      degraded: row.degraded,
      durationMs: row.durationMs,
      createdAt: row.createdAt.toISOString(),
    })),
    alerts: alertRows.map((row) => ({
      id: row.id,
      severity: row.severity,
      type: row.type,
      title: row.title,
      message: row.message,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
    })),
    watchlist: watchlistRows.map((row) => ({
      id: row.id,
      conditionId: row.conditionId,
      kind: row.kind,
      note: row.note,
      createdAt: row.createdAt.toISOString(),
    })),
    analyses: analysisRows.map(({ analysis, market }) => ({
      id: analysis.id,
      market: market.question,
      category: market.category ?? "Other",
      decision: analysis.decision,
      confidence: analysis.confidence,
      fairProbability: analysis.fairProbability,
      marketProbability: analysis.marketProbability,
      edge: analysis.expectedEdge,
      sentiment: analysis.sentiment,
      rationale: analysis.rationale,
      risks: analysis.risks,
      catalysts: analysis.catalysts,
      sources: analysis.sourceUrls,
      model: analysis.model,
      provider: analysis.provider,
      degraded: analysis.degraded,
      evidenceCount: analysis.evidenceCount,
      sourceAgreement: typeof (analysis.raw as Record<string, unknown> | null)?.verifiedAgreement === "number"
        ? ((analysis.raw as Record<string, unknown>).verifiedAgreement as number)
        : 0,
      latencyMs: analysis.latencyMs,
      createdAt: analysis.createdAt.toISOString(),
    })),
    markets: marketRows.map((market) => ({
      conditionId: market.conditionId,
      question: market.question,
      category: market.category ?? "Other",
      liquidity: market.liquidity,
      volume24h: market.volume24h,
      endDate: market.endDate?.toISOString() ?? null,
      outcomes: market.outcomes,
      active: market.active,
      feesEnabled: market.feesEnabled,
      lastSyncedAt: market.lastSyncedAt.toISOString(),
    })),
    activity: logs.map((log) => ({
      id: log.id,
      level: log.level,
      eventType: log.eventType,
      message: log.message,
      entityType: log.entityType,
      entityId: log.entityId,
      context: log.context,
      createdAt: log.createdAt.toISOString(),
    })),
    categories: [...categoryMap.entries()].map(([name, value]) => ({ name, ...value, winRate: value.trades ? value.wins / value.trades : 0 })),
    config,
    profiles: profiles.map((profile) => ({
      id: profile.id,
      name: profile.name,
      version: profile.version,
      isActive: profile.isActive,
      updatedAt: profile.updatedAt.toISOString(),
    })),
  };
}

export type DashboardData = Awaited<ReturnType<typeof getDashboardData>>;