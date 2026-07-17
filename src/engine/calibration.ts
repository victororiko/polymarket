import { and, desc, eq, isNotNull } from "drizzle-orm";

import { db } from "@/db/client";
import { analyses, equitySnapshots, markets, trades } from "@/db/schema";
import type { StrategyConfig } from "@/domain/config";

export interface ReliabilityBin {
  bucket: string;
  predicted: number;
  realized: number;
  count: number;
}

export interface CalibrationReport {
  sample: number;
  brierScore: number;
  logLoss: number;
  modelBrier: number;
  marketBrier: number;
  skillVsMarket: number;
  reliability: ReliabilityBin[];
  byCategory: Array<{ category: string; sample: number; brierScore: number }>;
}

const clampProb = (value: number) => Math.min(0.999999, Math.max(0.000001, value));

interface Prediction {
  predicted: number;
  market: number;
  realized: number;
  category: string;
}

async function collectPredictions(): Promise<Prediction[]> {
  const rows = await db
    .select({ analysis: analyses, market: markets })
    .from(analyses)
    .innerJoin(markets, eq(analyses.conditionId, markets.conditionId))
    .where(and(isNotNull(markets.resolvedOutcome), isNotNull(analyses.fairProbability)))
    .orderBy(desc(analyses.createdAt))
    .limit(5_000);

  const predictions: Prediction[] = [];
  for (const row of rows) {
    const outcome = (row.market.resolvedOutcome ?? "").toLowerCase();
    const realized = outcome === "yes" ? 1 : outcome === "no" ? 0 : undefined;
    if (realized === undefined) continue; // calibration is measured on binary Yes/No markets
    predictions.push({
      predicted: clampProb(row.analysis.fairProbability ?? 0.5),
      market: clampProb(row.analysis.marketProbability ?? 0.5),
      realized,
      category: row.market.category ?? "Other",
    });
  }
  return predictions;
}

/**
 * Computes forecasting-skill metrics (Brier score, log loss, reliability curve,
 * and skill versus the market baseline) over resolved binary markets. These are
 * the credibility metrics that P&L alone cannot demonstrate.
 */
export async function computeCalibration(): Promise<CalibrationReport> {
  const predictions = await collectPredictions();
  const sample = predictions.length;
  if (sample === 0) {
    return { sample: 0, brierScore: 0, logLoss: 0, modelBrier: 0, marketBrier: 0, skillVsMarket: 0, reliability: [], byCategory: [] };
  }

  let brier = 0;
  let marketBrier = 0;
  let logLoss = 0;
  const bins = Array.from({ length: 10 }, () => ({ predicted: 0, realized: 0, count: 0 }));
  const categories = new Map<string, { error: number; count: number }>();

  for (const item of predictions) {
    brier += (item.predicted - item.realized) ** 2;
    marketBrier += (item.market - item.realized) ** 2;
    logLoss += -(item.realized * Math.log(item.predicted) + (1 - item.realized) * Math.log(1 - item.predicted));
    const binIndex = Math.min(9, Math.floor(item.predicted * 10));
    bins[binIndex].predicted += item.predicted;
    bins[binIndex].realized += item.realized;
    bins[binIndex].count += 1;
    const category = categories.get(item.category) ?? { error: 0, count: 0 };
    category.error += (item.predicted - item.realized) ** 2;
    category.count += 1;
    categories.set(item.category, category);
  }

  const modelBrier = brier / sample;
  return {
    sample,
    brierScore: Number(modelBrier.toFixed(4)),
    logLoss: Number((logLoss / sample).toFixed(4)),
    modelBrier: Number(modelBrier.toFixed(4)),
    marketBrier: Number((marketBrier / sample).toFixed(4)),
    skillVsMarket: Number((marketBrier / sample - modelBrier).toFixed(4)),
    reliability: bins
      .map((bin, index) => ({
        bucket: `${index * 10}-${index * 10 + 10}%`,
        predicted: bin.count ? Number((bin.predicted / bin.count).toFixed(4)) : 0,
        realized: bin.count ? Number((bin.realized / bin.count).toFixed(4)) : 0,
        count: bin.count,
      }))
      .filter((bin) => bin.count > 0),
    byCategory: [...categories.entries()].map(([category, value]) => ({
      category,
      sample: value.count,
      brierScore: Number((value.error / value.count).toFixed(4)),
    })),
  };
}

export interface PromotionGate {
  name: string;
  passed: boolean;
  detail: string;
}

export interface PromotionReadiness {
  ready: boolean;
  gates: PromotionGate[];
}

/**
 * Evaluates objective paper-to-live promotion gates: resolved sample size,
 * calibration quality, realized edge after costs, win rate, and drawdown.
 */
export async function evaluatePromotion(config: StrategyConfig): Promise<PromotionReadiness> {
  const calibration = await computeCalibration();
  const closed = await db.query.trades.findMany({
    where: and(eq(trades.mode, "paper"), eq(trades.status, "closed")),
  });
  const equity = await db.query.equitySnapshots.findMany({
    where: eq(equitySnapshots.mode, "paper"),
    orderBy: [equitySnapshots.capturedAt],
    limit: 10_000,
  });

  const wins = closed.filter((trade) => trade.netRealizedPnl > 0).length;
  const winRate = closed.length ? wins / closed.length : 0;
  const netPnl = closed.reduce((sum, trade) => sum + trade.netRealizedPnl, 0);
  const invested = closed.reduce((sum, trade) => sum + trade.entryNotional, 0);
  const edgeAfterCosts = invested > 0 ? netPnl / invested : 0;
  let peak = 0;
  let drawdown = 0;
  for (const snapshot of equity) {
    peak = Math.max(peak, snapshot.equity);
    if (peak > 0) drawdown = Math.max(drawdown, (peak - snapshot.equity) / peak);
  }

  const gates: PromotionGate[] = [
    {
      name: "Resolved sample",
      passed: calibration.sample >= config.promotion.minResolvedSample,
      detail: `${calibration.sample} / ${config.promotion.minResolvedSample} resolved binary predictions`,
    },
    {
      name: "Calibration",
      passed: calibration.sample > 0 && calibration.brierScore <= config.promotion.maxBrierScore,
      detail: `Brier ${calibration.brierScore} (max ${config.promotion.maxBrierScore})`,
    },
    {
      name: "Edge after costs",
      passed: edgeAfterCosts >= config.promotion.minEdgeAfterCosts,
      detail: `${(edgeAfterCosts * 100).toFixed(2)}% realized (min ${(config.promotion.minEdgeAfterCosts * 100).toFixed(2)}%)`,
    },
    {
      name: "Win rate",
      passed: winRate >= config.promotion.minWinRate,
      detail: `${(winRate * 100).toFixed(1)}% over ${closed.length} closed`,
    },
    {
      name: "Drawdown",
      passed: drawdown <= config.promotion.maxDrawdownPct,
      detail: `${(drawdown * 100).toFixed(1)}% (max ${(config.promotion.maxDrawdownPct * 100).toFixed(1)}%)`,
    },
  ];

  return { ready: gates.every((gate) => gate.passed), gates };
}
