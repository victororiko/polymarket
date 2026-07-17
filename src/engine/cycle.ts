import { eq } from "drizzle-orm";

import { db } from "@/db/client";
import { engineState, markets, opportunities } from "@/db/schema";
import { resolutionWindowHours, type StrategyConfig } from "@/domain/config";
import type { AnalysisResult, MarketCandidate, TradeIntent } from "@/domain/types";
import { logger } from "@/lib/logger";
import {
  checkGeoblock,
  discoverCandidates,
  getMarketQuote,
  persistMarketAndQuote,
} from "@/services/polymarket";
import { getAnalysisById, getOrCreateAnalysis, searchMarketNews } from "@/services/zai";

import { raiseAlert, resolveAlert } from "./alerts";
import { expireStaleApprovals } from "./approvals";
import type { Broker } from "./broker";
import { createDecisionEnvelope } from "./decision-envelope";
import { manageOpenPositions } from "./exits";
import { buildTradeIntents } from "./opportunities";
import { evaluateRisk } from "./risk";
import { syncSettlements } from "./settlement";
import {
  acquireCycleLease,
  buildRiskContext,
  captureEquity,
  ensureEngineState,
  finalizeOpenedTrades,
  getActiveConfig,
  getWatchlistSets,
  recordActivity,
  recordCycleReport,
  releaseCycleLease,
  renewCycleLease,
  saveOpportunity,
  setOpportunityStatus,
  updateEngineState,
  type OpportunityEconomics,
  type WatchlistSets,
} from "./state";

type ActiveConfig = StrategyConfig;

function toCandidate(row: typeof markets.$inferSelect): MarketCandidate {
  return {
    conditionId: row.conditionId,
    eventId: row.eventId ?? undefined,
    slug: row.slug,
    question: row.question,
    description: row.description ?? undefined,
    resolutionSource: row.resolutionSource ?? undefined,
    category: row.category ?? undefined,
    outcomes: row.outcomes,
    tokenIds: row.tokenIds,
    indicativePrices: [],
    liquidity: row.liquidity,
    volume24h: row.volume24h,
    endDate: row.endDate ?? undefined,
    closeTime: row.closeTime ?? undefined,
    resolutionRules: row.resolutionRules ?? undefined,
    resolutionRulesHash: row.resolutionRulesHash ?? undefined,
    factors: row.factors,
    negRisk: row.negRisk,
    tickSize: row.tickSize,
    feesEnabled: row.feesEnabled,
    feeRate: row.feeRate,
    raw: row.raw ?? {},
  };
}

function horizonBucket(hours: number | undefined): string {
  if (hours === undefined || !Number.isFinite(hours)) return "unknown";
  if (hours <= 6) return "≤6h";
  if (hours <= 24) return "≤24h";
  if (hours <= 48) return "≤2d";
  if (hours <= 168) return "≤7d";
  if (hours <= 720) return "≤30d";
  if (hours <= 2_160) return "≤90d";
  return ">90d";
}

function computeEconomics(market: MarketCandidate, intent: TradeIntent, analysis: AnalysisResult, config: ActiveConfig): OpportunityEconomics & { targetPrice?: number; stopLossPrice?: number; resolvesAt?: Date } {
  const resolvesAt = market.endDate ?? market.closeTime ?? undefined;
  const hours = resolvesAt ? (resolvesAt.getTime() - Date.now()) / 3_600_000 : undefined;
  const capitalDurationDays = hours !== undefined ? Math.max(0, hours / 24) : undefined;
  const annualizedEdge = capitalDurationDays && capitalDurationDays > 0
    ? Math.min(99, intent.expectedEdge * (365 / Math.max(0.25, capitalDurationDays)))
    : undefined;
  const entry = intent.legs[0]?.limitPrice ?? 0;
  const targetPrice = intent.strategyType === "single" ? Math.min(0.999, entry * (1 + config.exits.targetProfitPct)) : undefined;
  const stopLossPrice = intent.strategyType === "single" ? Math.max(0.001, entry * (1 - config.exits.stopLossPct)) : undefined;
  return {
    fairProbability: analysis.fairProbability,
    marketProbability: intent.legs[0] ? intent.legs[0].limitPrice : undefined,
    resolvesAt,
    capitalDurationDays,
    annualizedEdge,
    horizonBucket: horizonBucket(hours),
    targetPrice,
    stopLossPrice,
  };
}

type EligibilityReason = "horizon" | "liquidity" | "category" | "watchlist";

function eligibility(
  market: MarketCandidate,
  config: ActiveConfig,
  watch: WatchlistSets,
  window: { minHours: number; maxHours: number },
): { eligible: boolean; reason?: EligibilityReason } {
  if (watch.excludes.has(market.conditionId)) return { eligible: false, reason: "watchlist" };
  if (market.liquidity < config.signals.minLiquidity || market.volume24h < config.signals.minVolume24h) {
    return { eligible: false, reason: "liquidity" };
  }
  const hours = market.endDate ? (market.endDate.getTime() - Date.now()) / 3_600_000 : undefined;
  if (hours === undefined) {
    if (!config.signals.includeUnknownResolution) return { eligible: false, reason: "horizon" };
  } else if (hours < window.minHours || hours > window.maxHours) {
    return { eligible: false, reason: "horizon" };
  }
  if (config.signals.requireResolutionSource && !(market.resolutionSource || market.description)) {
    return { eligible: false, reason: "category" };
  }
  if (config.signals.allowedCategories.length > 0 && !config.signals.allowedCategories.includes(market.category ?? "")) {
    return { eligible: false, reason: "category" };
  }
  const text = `${market.question} ${market.description ?? ""}`.toLowerCase();
  if (config.signals.excludedKeywords.some((keyword) => text.includes(keyword.toLowerCase()))) {
    return { eligible: false, reason: "category" };
  }
  return { eligible: true };
}

async function equityForMode(config: ActiveConfig): Promise<number> {
  const stateRow = await db.query.engineState.findFirst({ where: eq(engineState.id, "primary") });
  return config.execution.mode === "live"
    ? stateRow?.liveCash ?? 0
    : stateRow?.paperCash ?? config.execution.paperStartingBalance;
}

async function mapWithConcurrency<Input, Output>(
  items: Input[],
  concurrency: number,
  task: (item: Input) => Promise<Output>,
): Promise<Output[]> {
  const results = new Array<Output>(items.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await task(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, () => worker()));
  return results;
}

interface CycleCounters {
  discovered: number;
  horizonExcluded: number;
  liquidityExcluded: number;
  categoryExcluded: number;
  watchlistExcluded: number;
  quoteFailed: number;
  analyzed: number;
  analysisReused: number;
  analysisFailed: number;
  opportunities: number;
  approved: number;
  pendingApproval: number;
  rejected: number;
  executed: number;
  degraded: boolean;
}

function emptyCounters(): CycleCounters {
  return {
    discovered: 0,
    horizonExcluded: 0,
    liquidityExcluded: 0,
    categoryExcluded: 0,
    watchlistExcluded: 0,
    quoteFailed: 0,
    analyzed: 0,
    analysisReused: 0,
    analysisFailed: 0,
    opportunities: 0,
    approved: 0,
    pendingApproval: 0,
    rejected: 0,
    executed: 0,
    degraded: false,
  };
}

async function executeIntent(
  broker: Broker,
  intent: TradeIntent,
  market: MarketCandidate,
  config: ActiveConfig,
  opportunityId: string,
  analysis: AnalysisResult,
  quote: Awaited<ReturnType<typeof getMarketQuote>>,
  leaseId: string,
  leaseLost: () => boolean,
): Promise<{ executed: boolean; tradeIds: string[]; envelopeId: string }> {
  const riskContext = await buildRiskContext(intent, config);
  const risk = evaluateRisk(intent, riskContext, config);
  const envelopeId = await createDecisionEnvelope({
    opportunityId,
    intent,
    quote,
    config,
    riskContext,
    riskResult: risk,
    inputHash: typeof analysis.raw?.inputHash === "string" ? analysis.raw.inputHash : undefined,
  });
  if (!risk.approved) {
    await setOpportunityStatus(opportunityId, "rejected", { rejectionReason: risk.reasons.join(" "), riskReasons: risk.reasons, decisionEnvelopeId: envelopeId });
    return { executed: false, tradeIds: [], envelopeId };
  }
  if (intent.strategyType === "single" && analysis.sourceAgreement < config.signals.sourceAgreementMinimum) {
    const reason = "Independent-source agreement is below the configured minimum.";
    await setOpportunityStatus(opportunityId, "rejected", { rejectionReason: reason, riskReasons: [reason], decisionEnvelopeId: envelopeId });
    return { executed: false, tradeIds: [], envelopeId };
  }

  if (leaseLost() || !(await renewCycleLease(leaseId))) {
    await setOpportunityStatus(opportunityId, "rejected", { rejectionReason: "The cycle lease was lost before execution." });
    throw new Error("The cycle lease was lost before order submission.");
  }

  const tradeIds = await broker.open(intent, market, config, opportunityId, async () => {
    if (leaseLost() || !(await renewCycleLease(leaseId))) {
      throw new Error("The cycle lease was lost before exchange submission.");
    }
  });

  const economics = computeEconomics(market, intent, analysis, config);
  await finalizeOpenedTrades(tradeIds, {
    resolvesAt: economics.resolvesAt,
    capitalDurationDays: economics.capitalDurationDays,
    targetPrice: economics.targetPrice,
    stopLossPrice: economics.stopLossPrice,
    decisionEnvelopeId: envelopeId,
  });
  await setOpportunityStatus(opportunityId, "executed", { decisionEnvelopeId: envelopeId });
  await recordActivity("trade.opened", `Opened ${intent.strategyType} position in ${market.question}`, {
    entityType: "opportunity",
    entityId: opportunityId,
    context: { tradeIds, confidence: intent.confidence, expectedEdge: intent.expectedEdge, notional: risk.totalNotional },
  });
  return { executed: true, tradeIds, envelopeId };
}

/** Re-quotes and re-risks previously approved opportunities, then executes them. */
async function executeApprovedOpportunities(
  broker: Broker,
  config: ActiveConfig,
  leaseId: string,
  leaseLost: () => boolean,
  counters: CycleCounters,
) {
  const approved = await db
    .select({ opportunity: opportunities, market: markets })
    .from(opportunities)
    .innerJoin(markets, eq(opportunities.conditionId, markets.conditionId))
    .where(eq(opportunities.status, "approved"))
    .limit(20);

  for (const { opportunity, market: marketRow } of approved) {
    try {
      const market = toCandidate(marketRow);
      const quote = await getMarketQuote(market);
      await persistMarketAndQuote(market, quote);
      const analysis = opportunity.analysisId ? await getAnalysisById(opportunity.analysisId) : undefined;
      if (!analysis) {
        await setOpportunityStatus(opportunity.id, "expired", { rejectionReason: "The supporting analysis is no longer available." });
        continue;
      }
      const equity = await equityForMode(config);
      const intents = buildTradeIntents(market, quote, analysis, config, equity);
      const match = intents.find(
        (candidate) => candidate.strategyType === opportunity.strategyType &&
          (candidate.strategyType === "arbitrage" || candidate.legs[0]?.outcome === opportunity.outcome),
      );
      if (!match) {
        await setOpportunityStatus(opportunity.id, "expired", { rejectionReason: "Conditions changed; the approved edge is no longer executable." });
        continue;
      }
      const result = await executeIntent(broker, match, market, config, opportunity.id, analysis, quote, leaseId, leaseLost);
      if (result.executed) counters.executed += 1;
      else counters.rejected += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Approved execution failed.";
      logger.warn({ opportunityId: opportunity.id, error: message }, "Approved opportunity execution failed");
      await recordActivity("execution.failed", message, { level: "error", entityType: "opportunity", entityId: opportunity.id });
    }
  }
}

async function runOwnedTradingCycle(
  broker: Broker,
  config: ActiveConfig,
  leaseId: string,
  leaseLost: () => boolean,
) {
  const state = await ensureEngineState(config);
  if (state?.killSwitch) {
    await broker.cancelAll();
    await recordActivity("cycle.blocked", "Trading cycle blocked by the emergency kill switch.", { level: "critical" });
    return;
  }

  const startedAt = new Date();
  const counters = emptyCounters();
  await updateEngineState({ status: "running", mode: config.execution.mode, lastHeartbeatAt: startedAt, lastError: null });
  await recordActivity("cycle.started", "Autonomous market scan started.", { context: { mode: config.execution.mode } });

  if (config.execution.mode === "live" && config.safety.requireGeoblockCheck) {
    const geo = await checkGeoblock();
    await updateEngineState({ geoblockAllowed: geo.allowed, geoblockCountry: geo.country, geoblockCheckedAt: new Date() });
    if (!geo.allowed) throw new Error(`Live trading is not permitted from ${geo.country ?? "the current region"}.`);
  }

  await broker.reconcile();
  await broker.refreshBalance();
  await syncSettlements(config);
  await manageOpenPositions(broker, config);
  await expireStaleApprovals(config);

  // Authoritative reconciliation gate: in live mode, freeze new entries until the
  // local ledger matches the exchange, but continue exits and settlement.
  const gateState = await db.query.engineState.findFirst({ where: eq(engineState.id, "primary") });
  const entriesFrozen = config.execution.mode === "live" &&
    config.reconciliation.requireCleanStartForLive &&
    gateState?.reconciliationOk === false;
  if (entriesFrozen) {
    await raiseAlert(config, {
      type: "reconciliation.drift",
      severity: "critical",
      title: "Live entries frozen: reconciliation drift",
      message: "The local ledger does not match the exchange; new entries are blocked until reconciled.",
      dedupKey: "reconciliation.drift",
      context: gateState?.reconciliationDrift ?? undefined,
    });
  } else {
    await resolveAlert("reconciliation.drift");
  }

  await executeApprovedOpportunities(broker, config, leaseId, leaseLost, counters);

  const { candidates, discovered } = await discoverCandidates(
    config.scheduler.maxMarketsPerCycle,
    config.scheduler.marketRefreshMinutes,
  );
  counters.discovered = discovered;

  const watch = await getWatchlistSets();
  const window = resolutionWindowHours(config);
  const eligible: MarketCandidate[] = [];
  for (const market of candidates) {
    const check = eligibility(market, config, watch, window);
    if (check.eligible) {
      eligible.push(market);
    } else if (check.reason === "horizon") counters.horizonExcluded += 1;
    else if (check.reason === "liquidity") counters.liquidityExcluded += 1;
    else if (check.reason === "watchlist") counters.watchlistExcluded += 1;
    else counters.categoryExcluded += 1;
  }

  const researched = await mapWithConcurrency(eligible, config.analysis.maxConcurrentAnalyses, async (market) => {
    try {
      const quote = await getMarketQuote(market);
      if (quote.spread !== undefined && quote.spread > config.signals.maxSpreadPct) return undefined;
      const persistResult = await persistMarketAndQuote(market, quote);
      if (persistResult.contractChanged) {
        await recordActivity("market.contract_changed", `Resolution contract changed for ${market.question}; entries frozen this cycle.`, {
          level: "warn",
          entityType: "market",
          entityId: market.conditionId,
        });
        await raiseAlert(config, {
          type: "market.contract_changed",
          severity: "warning",
          title: "Resolution contract changed",
          message: `Rules or dates changed for ${market.question}.`,
          dedupKey: `contract:${market.conditionId}`,
          context: { conditionId: market.conditionId, previousHash: persistResult.previousHash },
        });
        return undefined;
      }

      let analysis: AnalysisResult | undefined;
      if (config.execution.strategyMode !== "arbitrage") {
        const evidence = await searchMarketNews(market, config).catch(() => []);
        const outcome = await getOrCreateAnalysis(market, quote, evidence, config, market.resolutionRulesHash);
        analysis = outcome.result;
        if (outcome.reused) counters.analysisReused += 1;
        else counters.analyzed += 1;
        if (outcome.degraded) counters.degraded = true;
      }
      return { market, quote, analysis };
    } catch (error) {
      counters.quoteFailed += 1;
      const message = error instanceof Error ? error.message : "Unknown market-research error.";
      logger.warn({ conditionId: market.conditionId, error: message }, "Market research failed");
      await recordActivity("market.failed", message, { level: "warn", entityType: "market", entityId: market.conditionId });
      return undefined;
    }
  });

  const requireApproval = config.execution.approvalMode === "require_approval";

  for (const result of researched) {
    if (!result) continue;
    const { market, quote } = result;
    const analysis = result.analysis ?? {
      id: crypto.randomUUID(),
      decision: "hold" as const,
      confidence: 0,
      fairProbability: 0.5,
      sentiment: 0,
      rationale: "Arbitrage-only evaluation.",
      risks: [],
      catalysts: [],
      sourceUrls: [],
      sourceAgreement: 0,
      rulesAmbiguous: true,
      model: config.analysis.model,
      latencyMs: 0,
      raw: {},
    };
    try {
      const equity = await equityForMode(config);
      const intents = buildTradeIntents(market, quote, analysis, config, equity);
      for (const intent of intents) {
        const economics = computeEconomics(market, intent, analysis, config);
        const opportunityId = await saveOpportunity(intent, economics, requireApproval ? "require_approval" : "autonomous");
        counters.opportunities += 1;

        if (requireApproval) {
          const riskContext = await buildRiskContext(intent, config);
          const risk = evaluateRisk(intent, riskContext, config);
          const envelopeId = await createDecisionEnvelope({
            opportunityId,
            intent,
            quote,
            config,
            riskContext,
            riskResult: risk,
            inputHash: typeof analysis.raw?.inputHash === "string" ? analysis.raw.inputHash : undefined,
          });
          if (!risk.approved) {
            await setOpportunityStatus(opportunityId, "rejected", { rejectionReason: risk.reasons.join(" "), riskReasons: risk.reasons, decisionEnvelopeId: envelopeId });
            counters.rejected += 1;
            continue;
          }
          await setOpportunityStatus(opportunityId, "pending_approval", { decisionEnvelopeId: envelopeId });
          counters.pendingApproval += 1;
          if (config.alerts.notifyOnApprovalNeeded) {
            await raiseAlert(config, {
              type: "approval.needed",
              severity: "warning",
              title: "Trade awaiting approval",
              message: `${intent.strategyType} ${intent.legs[0]?.outcome ?? "position"} in ${market.question} needs approval.`,
              dedupKey: `approval:${opportunityId}`,
              context: { opportunityId, confidence: intent.confidence, expectedEdge: intent.expectedEdge },
            });
          }
          continue;
        }

        const result2 = await executeIntent(broker, intent, market, config, opportunityId, analysis, quote, leaseId, leaseLost);
        if (result2.executed) counters.executed += 1;
        else counters.rejected += 1;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown market-execution error.";
      logger.warn({ conditionId: market.conditionId, error: message }, "Market execution failed");
      await recordActivity("execution.failed", message, { level: "error", entityType: "market", entityId: market.conditionId });
    }
  }

  await captureEquity(config.execution.mode);
  await updateEngineState({
    cycle: (state?.cycle ?? 0) + 1,
    lastScanAt: new Date(),
    lastHeartbeatAt: new Date(),
    degradedMode: counters.degraded,
  });
  await recordCycleReport({
    cycle: (state?.cycle ?? 0) + 1,
    mode: config.execution.mode,
    discovered: counters.discovered,
    horizonExcluded: counters.horizonExcluded,
    liquidityExcluded: counters.liquidityExcluded,
    categoryExcluded: counters.categoryExcluded,
    watchlistExcluded: counters.watchlistExcluded,
    quoteFailed: counters.quoteFailed,
    analyzed: counters.analyzed,
    analysisReused: counters.analysisReused,
    analysisFailed: counters.analysisFailed,
    opportunities: counters.opportunities,
    approved: counters.approved,
    pendingApproval: counters.pendingApproval,
    rejected: counters.rejected,
    executed: counters.executed,
    degraded: counters.degraded,
    durationMs: Date.now() - startedAt.getTime(),
    startedAt,
  });
  await recordActivity("cycle.completed", `Cycle completed across ${eligible.length} eligible markets.`, {
    context: { durationMs: Date.now() - startedAt.getTime(), candidateCount: eligible.length, executed: counters.executed, pendingApproval: counters.pendingApproval },
  });
}

export async function runTradingCycle(broker: Broker) {
  const config = await getActiveConfig();
  await ensureEngineState(config);
  const leaseId = crypto.randomUUID();
  if (!(await acquireCycleLease(leaseId))) {
    throw new Error("Another trading cycle currently owns the execution lease.");
  }

  let lost = false;
  const renewTimer = setInterval(() => {
    void renewCycleLease(leaseId)
      .then((renewed) => { if (!renewed) lost = true; })
      .catch(() => { lost = true; });
  }, 30_000);

  try {
    await runOwnedTradingCycle(broker, config, leaseId, () => lost);
  } finally {
    clearInterval(renewTimer);
    await releaseCycleLease(leaseId);
  }
}
