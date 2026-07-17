import { z } from "zod";

const percent = z.number().min(0).max(1);
const positiveMoney = z.number().positive().max(10_000_000);

export const strategyConfigSchema = z
  .object({
    execution: z.object({
      mode: z.enum(["paper", "live"]).default("paper"),
      strategyMode: z.enum(["single", "arbitrage", "both"]).default("both"),
      approvalMode: z.enum(["autonomous", "require_approval"]).default("autonomous"),
      approvalTimeoutMinutes: z.number().int().min(1).max(1_440).default(30),
      orderType: z.enum(["GTC", "GTD", "FOK", "FAK"]).default("FAK"),
      postOnly: z.boolean().default(false),
      liveTradingAcknowledged: z.boolean().default(false),
      paperStartingBalance: positiveMoney.default(10_000),
      maxSlippagePct: percent.default(0.02),
      orderTimeoutSeconds: z.number().int().min(2).max(300).default(20),
      partialFillPolicy: z.enum(["accept", "cancel_remainder", "all_or_none"]).default("cancel_remainder"),
    }),
    sizing: z.object({
      method: z.enum(["fixed", "percent_equity", "kelly_fractional"]).default("fixed"),
      fixedTradeAmount: positiveMoney.default(25),
      minTradeAmount: positiveMoney.default(5),
      maxTradeAmount: positiveMoney.default(100),
      equityRiskPct: percent.default(0.01),
      kellyFraction: percent.default(0.25),
    }),
    risk: z.object({
      maxTradesPerDay: z.number().int().min(1).max(10_000).default(10),
      maxOpenPositions: z.number().int().min(1).max(1_000).default(5),
      maxEntriesPerMarket: z.number().int().min(1).max(100).default(1),
      allowMultipleEntries: z.boolean().default(false),
      maxDailyNotional: positiveMoney.default(500),
      maxTotalExposure: positiveMoney.default(500),
      maxMarketExposure: positiveMoney.default(100),
      maxEventExposure: positiveMoney.default(200),
      dailyLossLimit: positiveMoney.default(75),
      monthlyLossLimit: positiveMoney.default(500),
      maxConsecutiveLosses: z.number().int().min(1).max(100).default(4),
      cooldownAfterLossMinutes: z.number().int().min(0).max(10_080).default(30),
      correlationExposureLimit: positiveMoney.default(250),
      emergencyDrawdownPct: percent.default(0.15),
      useScenarioRisk: z.boolean().default(true),
      maxFactorExposure: positiveMoney.default(300),
    }),
    exits: z.object({
      targetProfitPct: percent.default(0.12),
      stopLossPct: percent.default(0.08),
      trailingStopEnabled: z.boolean().default(true),
      trailingStopPct: percent.default(0.05),
      autoCloseEnabled: z.boolean().default(true),
      closeOnConfidenceReversal: z.boolean().default(true),
      reversalConfidenceThreshold: percent.default(0.7),
      maxPositionAgeMinutes: z.number().int().min(1).max(525_600).default(10_080),
      closeBeforeResolutionMinutes: z.number().int().min(0).max(43_200).default(30),
    }),
    signals: z.object({
      confidenceThreshold: percent.default(0.6),
      minExpectedEdgePct: percent.default(0.04),
      minArbitrageEdgePct: percent.default(0.015),
      minLiquidity: z.number().min(0).default(2_500),
      maxSpreadPct: percent.default(0.08),
      minVolume24h: z.number().min(0).default(1_000),
      resolutionHorizon: z
        .enum(["1h", "3h", "6h", "12h", "24h", "2d", "7d", "30d", "60d", "90d", "custom"])
        .default("custom"),
      includeUnknownResolution: z.boolean().default(false),
      minHoursToResolution: z.number().min(0).max(87_600).default(2),
      maxDaysToResolution: z.number().min(0).max(3_650).default(365),
      requireResolutionSource: z.boolean().default(true),
      sourceAgreementMinimum: z.number().int().min(1).max(20).default(2),
      allowedCategories: z.array(z.string()).default([]),
      excludedKeywords: z.array(z.string()).default([]),
      allowYes: z.boolean().default(true),
      allowNo: z.boolean().default(true),
    }),
    analysis: z.object({
      model: z.string().min(1).default("glm-5.2"),
      temperature: z.number().min(0).max(2).default(0.2),
      reasoningEffort: z.enum(["low", "medium", "high", "max"]).default("high"),
      maxTokens: z.number().int().min(256).max(128_000).default(4_096),
      newsEnabled: z.boolean().default(true),
      newsLookbackHours: z.number().int().min(1).max(8_760).default(72),
      newsResultCount: z.number().int().min(1).max(50).default(10),
      sentimentWeight: percent.default(0.2),
      marketDataWeight: percent.default(0.3),
      fundamentalsWeight: percent.default(0.5),
      maxConcurrentAnalyses: z.number().int().min(1).max(50).default(2),
      analysisTtlMinutes: z.number().int().min(1).max(1_440).default(30),
      dedupeByInputHash: z.boolean().default(true),
      maxRetries: z.number().int().min(0).max(6).default(2),
      retryBaseMs: z.number().int().min(100).max(10_000).default(750),
      repairMalformedOutput: z.boolean().default(true),
      fallbackModel: z.string().max(60).default(""),
      circuitBreakerThreshold: z.number().int().min(1).max(50).default(5),
      circuitCooldownMinutes: z.number().int().min(1).max(240).default(10),
      evidenceCharBudget: z.number().int().min(500).max(20_000).default(2_500),
    }),
    settlement: z.object({
      settlePaperOnResolution: z.boolean().default(true),
      autoRedeem: z.boolean().default(true),
      redeemMinValue: positiveMoney.default(1),
      disputeWindowMinutes: z.number().int().min(0).max(43_200).default(120),
      trackTimeToResolution: z.boolean().default(true),
    }),
    alerts: z.object({
      enabled: z.boolean().default(true),
      staleHeartbeatSeconds: z.number().int().min(15).max(3_600).default(90),
      maxCycleFailures: z.number().int().min(1).max(20).default(3),
      lowCollateralThreshold: positiveMoney.default(25),
      drawdownAlertPct: percent.default(0.1),
      notifyOnApprovalNeeded: z.boolean().default(true),
      notifyBeforeResolutionMinutes: z.number().int().min(0).max(43_200).default(60),
    }),
    promotion: z.object({
      minResolvedSample: z.number().int().min(1).max(10_000).default(30),
      maxBrierScore: percent.default(0.25),
      minEdgeAfterCosts: percent.default(0.02),
      maxDrawdownPct: percent.default(0.2),
      minWinRate: percent.default(0.5),
    }),
    reconciliation: z.object({
      requireCleanStartForLive: z.boolean().default(true),
      driftToleranceUsd: positiveMoney.default(1),
      quarantineOrphans: z.boolean().default(true),
    }),
    scheduler: z.object({
      scanIntervalSeconds: z.number().int().min(10).max(86_400).default(60),
      marketRefreshMinutes: z.number().int().min(1).max(1_440).default(10),
      maxMarketsPerCycle: z.number().int().min(1).max(1_000).default(25),
      activeHoursStartUtc: z.number().int().min(0).max(23).default(0),
      activeHoursEndUtc: z.number().int().min(0).max(23).default(23),
      runOnWeekends: z.boolean().default(true),
    }),
    safety: z.object({
      requireGeoblockCheck: z.boolean().default(true),
      staleMarketDataSeconds: z.number().int().min(1).max(3_600).default(30),
      staleNewsHours: z.number().int().min(1).max(8_760).default(48),
      heartbeatSeconds: z.number().int().min(2).max(9).default(5),
      cancelOrdersOnShutdown: z.boolean().default(true),
      rejectAmbiguousRules: z.boolean().default(true),
      requireHumanApprovalAbove: positiveMoney.default(250),
    }),
  })
  .superRefine((config, context) => {
    if (config.sizing.minTradeAmount > config.sizing.maxTradeAmount) {
      context.addIssue({
        code: "custom",
        path: ["sizing", "minTradeAmount"],
        message: "Minimum trade amount cannot exceed maximum trade amount.",
      });
    }
    if (config.execution.mode === "live" && !config.execution.liveTradingAcknowledged) {
      context.addIssue({
        code: "custom",
        path: ["execution", "liveTradingAcknowledged"],
        message: "Live trading requires explicit acknowledgement.",
      });
    }
    if (config.execution.mode === "live" && config.execution.orderType !== "FOK") {
      context.addIssue({
        code: "custom",
        path: ["execution", "orderType"],
        message: "Live trading requires FOK orders so no remainder can rest or partially fill.",
      });
    }
    if (config.execution.mode === "live" && config.execution.partialFillPolicy !== "all_or_none") {
      context.addIssue({
        code: "custom",
        path: ["execution", "partialFillPolicy"],
        message: "Live trading requires the all-or-none partial-fill policy.",
      });
    }
    if (config.execution.mode === "live" && config.execution.postOnly) {
      context.addIssue({
        code: "custom",
        path: ["execution", "postOnly"],
        message: "Post-only is incompatible with fail-closed live FOK execution.",
      });
    }
    if (config.execution.mode === "live" && !config.safety.requireGeoblockCheck) {
      context.addIssue({
        code: "custom",
        path: ["safety", "requireGeoblockCheck"],
        message: "Geographic eligibility checks are mandatory in live mode.",
      });
    }
  });

export type StrategyConfig = z.infer<typeof strategyConfigSchema>;

export const defaultStrategyConfig: StrategyConfig = strategyConfigSchema.parse({
  execution: {},
  sizing: {},
  risk: {},
  exits: {},
  signals: {},
  analysis: {},
  settlement: {},
  alerts: {},
  promotion: {},
  reconciliation: {},
  scheduler: {},
  safety: {},
});

export type ResolutionHorizon = StrategyConfig["signals"]["resolutionHorizon"];

const horizonHours: Record<Exclude<ResolutionHorizon, "custom">, number> = {
  "1h": 1,
  "3h": 3,
  "6h": 6,
  "12h": 12,
  "24h": 24,
  "2d": 48,
  "7d": 168,
  "30d": 720,
  "60d": 1_440,
  "90d": 2_160,
};

/**
 * Resolves the effective [minHours, maxHours] window for candidate markets.
 * When a preset horizon is selected it caps the maximum; the configured
 * minimum still applies so users can exclude near-instant resolutions.
 */
export function resolutionWindowHours(config: StrategyConfig): { minHours: number; maxHours: number } {
  const minHours = config.signals.minHoursToResolution;
  if (config.signals.resolutionHorizon === "custom") {
    return { minHours, maxHours: config.signals.maxDaysToResolution * 24 };
  }
  const maxHours = horizonHours[config.signals.resolutionHorizon];
  return { minHours: Math.min(minHours, maxHours), maxHours };
}