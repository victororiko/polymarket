import type { StrategyConfig } from "@/domain/config";
import type { RiskContext, TradeIntent } from "@/domain/types";

export interface RiskDecision {
  approved: boolean;
  reasons: string[];
  totalNotional: number;
}

export function evaluateRisk(intent: TradeIntent, context: RiskContext, config: StrategyConfig): RiskDecision {
  const reasons: string[] = [];
  const totalNotional = intent.legs.reduce((sum, leg) => sum + leg.notional, 0);
  const quoteAgeSeconds = (context.now.getTime() - intent.quoteCapturedAt.getTime()) / 1_000;

  if (context.killSwitch) reasons.push("The emergency kill switch is active.");
  if (context.mode === "live" && config.safety.requireGeoblockCheck && context.geoblockAllowed !== true) {
    reasons.push("Live order placement has not passed the geographic eligibility check.");
  }
  if (context.mode === "live" && !context.geoblockFresh) reasons.push("The geographic eligibility check is stale.");
  if (context.mode === "live" && !context.accountDataFresh) reasons.push("The live collateral balance is stale or unavailable.");
  if (quoteAgeSeconds > config.safety.staleMarketDataSeconds) reasons.push("The executable quote is stale.");
  if (intent.confidence < config.signals.confidenceThreshold) reasons.push("Confidence is below the configured threshold.");
  if (context.tradesToday >= config.risk.maxTradesPerDay) reasons.push("The daily trade-count limit has been reached.");
  if (context.openPositions + intent.legs.length > config.risk.maxOpenPositions) reasons.push("The open-position limit would be exceeded.");
  if (!config.risk.allowMultipleEntries && context.entriesInMarket > 0) reasons.push("A trade has already been entered in this market.");
  if (context.entriesInMarket >= config.risk.maxEntriesPerMarket) reasons.push("The per-market entry limit has been reached.");
  if (context.dailyNotional + totalNotional > config.risk.maxDailyNotional) reasons.push("The daily notional limit would be exceeded.");
  if (totalNotional > context.availableCash) reasons.push("Available collateral is insufficient for the requested trade.");
  if (context.totalExposure + totalNotional > config.risk.maxTotalExposure) reasons.push("The total exposure limit would be exceeded.");
  if (context.marketExposure + totalNotional > config.risk.maxMarketExposure) reasons.push("The market exposure limit would be exceeded.");
  if (context.eventExposure + totalNotional > config.risk.maxEventExposure) reasons.push("The event exposure limit would be exceeded.");
  if (context.correlatedExposure + totalNotional > config.risk.correlationExposureLimit) reasons.push("The correlated exposure limit would be exceeded.");
  if (config.risk.useScenarioRisk && context.factorExposure > config.risk.maxFactorExposure) {
    reasons.push(`The scenario risk limit for ${context.scenarioFactor ?? "a shared factor"} would be exceeded.`);
  }
  if (context.dailyPnl <= -config.risk.dailyLossLimit) reasons.push("The daily loss limit has been reached.");
  if (context.monthlyPnl <= -config.risk.monthlyLossLimit) reasons.push("The monthly loss limit has been reached.");
  if (context.drawdownPct >= config.risk.emergencyDrawdownPct) reasons.push("The emergency equity drawdown limit has been reached.");
  if (context.consecutiveLosses >= config.risk.maxConsecutiveLosses) reasons.push("The consecutive-loss circuit breaker is active.");
  if (totalNotional > config.safety.requireHumanApprovalAbove) reasons.push("The order exceeds the autonomous approval ceiling.");

  if (context.lastLossAt && config.risk.cooldownAfterLossMinutes > 0) {
    const cooldownEndsAt = context.lastLossAt.getTime() + config.risk.cooldownAfterLossMinutes * 60_000;
    if (context.now.getTime() < cooldownEndsAt) reasons.push("The post-loss cooldown is still active.");
  }

  return { approved: reasons.length === 0, reasons, totalNotional };
}