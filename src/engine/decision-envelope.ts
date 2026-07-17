import { eq } from "drizzle-orm";

import { db } from "@/db/client";
import { analysisEvidence, configurations, decisionEnvelopes } from "@/db/schema";
import type { StrategyConfig } from "@/domain/config";
import type { MarketQuote, RiskContext, TradeIntent } from "@/domain/types";

import type { RiskDecision } from "./risk";
import { sha256 } from "@/services/analysis-input";

export function configHash(config: StrategyConfig): string {
  return sha256(JSON.stringify(config));
}

function buildId(): string {
  return process.env.BUILD_ID ?? process.env.npm_package_version ?? "dev";
}

export interface EnvelopeInput {
  opportunityId: string;
  intent: TradeIntent;
  quote: MarketQuote;
  config: StrategyConfig;
  configId?: string;
  configVersion?: number;
  riskContext: RiskContext;
  riskResult: RiskDecision;
  inputHash?: string;
  promptHash?: string;
  approval?: Record<string, unknown>;
}

/**
 * Persists an immutable, reproducible record of exactly why and how a trade was
 * decided: config hash/version, build, model params, prompt/input hashes, cited
 * evidence IDs, the exact executable book, and the full risk inputs and result.
 */
export async function createDecisionEnvelope(input: EnvelopeInput): Promise<string> {
  const id = crypto.randomUUID();
  const evidenceRows = input.intent.analysisId
    ? await db.query.analysisEvidence.findMany({ where: eq(analysisEvidence.analysisId, input.intent.analysisId) })
    : [];
  let configId = input.configId;
  let configVersion = input.configVersion;
  if (configId === undefined || configVersion === undefined) {
    const active = await db.query.configurations.findFirst({ where: eq(configurations.isActive, true) });
    configId = configId ?? active?.id;
    configVersion = configVersion ?? active?.version;
  }

  await db.insert(decisionEnvelopes).values({
    id,
    opportunityId: input.opportunityId,
    conditionId: input.intent.conditionId,
    analysisId: input.intent.analysisId,
    strategyType: input.intent.strategyType,
    mode: input.config.execution.mode,
    configId: configId,
    configVersion: configVersion,
    configHash: configHash(input.config),
    buildId: buildId(),
    model: input.config.analysis.model,
    modelParams: {
      temperature: input.config.analysis.temperature,
      reasoningEffort: input.config.analysis.reasoningEffort,
      maxTokens: input.config.analysis.maxTokens,
      weights: {
        fundamentals: input.config.analysis.fundamentalsWeight,
        marketData: input.config.analysis.marketDataWeight,
        sentiment: input.config.analysis.sentimentWeight,
      },
    },
    promptHash: input.promptHash,
    inputHash: input.inputHash,
    evidenceIds: evidenceRows.map((row) => row.id),
    bookSnapshot: {
      capturedAt: input.quote.capturedAt.toISOString(),
      yesBid: input.quote.yesBid,
      yesAsk: input.quote.yesAsk,
      noBid: input.quote.noBid,
      noAsk: input.quote.noAsk,
      books: input.quote.books,
    } as unknown as Record<string, unknown>,
    riskContext: {
      equity: input.riskContext.equity,
      availableCash: input.riskContext.availableCash,
      totalExposure: input.riskContext.totalExposure,
      factorExposure: input.riskContext.factorExposure,
      scenarioFactor: input.riskContext.scenarioFactor,
      drawdownPct: input.riskContext.drawdownPct,
    },
    riskResult: {
      approved: input.riskResult.approved,
      reasons: input.riskResult.reasons,
      totalNotional: input.riskResult.totalNotional,
    },
    approval: input.approval,
    signedOrderIds: [],
  });
  return id;
}

export async function attachSignedOrders(envelopeId: string, orderIds: string[]): Promise<void> {
  if (!orderIds.length) return;
  await db.update(decisionEnvelopes).set({ signedOrderIds: orderIds }).where(eq(decisionEnvelopes.id, envelopeId));
}
