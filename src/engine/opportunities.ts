import Decimal from "decimal.js";

import type { StrategyConfig } from "@/domain/config";
import type { AnalysisResult, MarketCandidate, MarketQuote, OutcomeBook, TradeIntent } from "@/domain/types";

import { calculateTakerFee, calculateVwap } from "./accounting";

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

function findBook(quote: MarketQuote, outcome: string): OutcomeBook | undefined {
  return quote.books.find((book) => book.outcome.toLowerCase() === outcome.toLowerCase());
}

export function calculatePositionNotional(
  probability: number,
  entryPrice: number,
  equity: number,
  config: StrategyConfig,
): number {
  let amount = config.sizing.fixedTradeAmount;

  if (config.sizing.method === "percent_equity") {
    amount = (equity * config.sizing.equityRiskPct) / Math.max(config.exits.stopLossPct, 0.01);
  } else if (config.sizing.method === "kelly_fractional") {
    const odds = (1 - entryPrice) / Math.max(entryPrice, 0.0001);
    const fullKelly = Math.max(0, (odds * probability - (1 - probability)) / Math.max(odds, 0.0001));
    amount = equity * fullKelly * config.sizing.kellyFraction;
  }

  return clamp(amount, config.sizing.minTradeAmount, config.sizing.maxTradeAmount);
}

function directionalIntent(
  market: MarketCandidate,
  quote: MarketQuote,
  analysis: AnalysisResult,
  config: StrategyConfig,
  equity: number,
): TradeIntent | undefined {
  if (analysis.decision !== "buy_yes" && analysis.decision !== "buy_no") return undefined;
  if (
    analysis.confidence < config.signals.confidenceThreshold ||
    (config.safety.rejectAmbiguousRules && analysis.rulesAmbiguous)
  ) return undefined;

  const outcome = analysis.decision === "buy_yes" ? "Yes" : "No";
  if ((outcome === "Yes" && !config.signals.allowYes) || (outcome === "No" && !config.signals.allowNo)) return undefined;

  const book = findBook(quote, outcome);
  const ask = book?.asks.reduce((best, level) => Math.min(best, level.price), Number.POSITIVE_INFINITY);
  if (!book || ask === undefined || !Number.isFinite(ask) || ask <= 0 || ask >= 1) return undefined;

  const outcomeProbability = outcome === "Yes" ? analysis.fairProbability : 1 - analysis.fairProbability;
  const requestedNotional = calculatePositionNotional(outcomeProbability, ask, equity, config);
  const depth = calculateVwap(
    book.asks.filter((level) => level.price <= ask * (1 + config.execution.maxSlippagePct)),
    requestedNotional,
    "notional",
  );
  if (
    depth.filledQuantity <= 0 ||
    depth.notional < config.sizing.minTradeAmount ||
    (config.execution.partialFillPolicy === "all_or_none" && !depth.fullyFilled)
  ) return undefined;

  const feePerShare = calculateTakerFee(1, depth.averagePrice, quote.feeRate);
  const latencyReserve = depth.averagePrice * config.execution.maxSlippagePct;
  const expectedEdge = new Decimal(outcomeProbability)
    .minus(depth.averagePrice)
    .minus(feePerShare)
    .minus(latencyReserve)
    .toNumber();
  if (expectedEdge < config.signals.minExpectedEdgePct) return undefined;

  return {
    id: crypto.randomUUID(),
    analysisId: analysis.id,
    conditionId: market.conditionId,
    eventId: market.eventId,
    strategyType: "single",
    confidence: analysis.confidence,
    expectedEdge,
    rationale: analysis.rationale,
    createdAt: new Date(),
    quoteCapturedAt: quote.capturedAt,
    legs: [{
      tokenId: book.tokenId,
      outcome,
      side: "buy",
      limitPrice: depth.worstPrice,
      quantity: depth.filledQuantity,
      notional: depth.notional,
      book,
    }],
  };
}

function arbitrageIntent(
  market: MarketCandidate,
  quote: MarketQuote,
  config: StrategyConfig,
  equity: number,
): TradeIntent | undefined {
  const yesBook = findBook(quote, "Yes");
  const noBook = findBook(quote, "No");
  const yesAsk = yesBook?.asks.reduce((best, level) => Math.min(best, level.price), Number.POSITIVE_INFINITY);
  const noAsk = noBook?.asks.reduce((best, level) => Math.min(best, level.price), Number.POSITIVE_INFINITY);
  if (
    !yesBook ||
    !noBook ||
    yesAsk === undefined ||
    noAsk === undefined ||
    !Number.isFinite(yesAsk) ||
    !Number.isFinite(noAsk)
  ) return undefined;

  const bestCompleteSetCost = new Decimal(yesAsk)
    .add(noAsk)
    .add(calculateTakerFee(1, yesAsk, quote.feeRate))
    .add(calculateTakerFee(1, noAsk, quote.feeRate));
  const totalNotional = clamp(config.sizing.fixedTradeAmount, config.sizing.minTradeAmount, Math.min(config.sizing.maxTradeAmount, equity));
  const requestedQuantity = new Decimal(totalNotional).div(bestCompleteSetCost).toDecimalPlaces(8).toNumber();
  const yesDepth = calculateVwap(
    yesBook.asks.filter((level) => level.price <= yesAsk * (1 + config.execution.maxSlippagePct)),
    requestedQuantity,
    "quantity",
  );
  const noDepth = calculateVwap(
    noBook.asks.filter((level) => level.price <= noAsk * (1 + config.execution.maxSlippagePct)),
    requestedQuantity,
    "quantity",
  );
  const quantity = Math.min(yesDepth.filledQuantity, noDepth.filledQuantity);
  if (
    quantity <= 0 ||
    (config.execution.partialFillPolicy === "all_or_none" && quantity + 0.00000001 < requestedQuantity)
  ) return undefined;
  const executableYes = calculateVwap(yesBook.asks, quantity, "quantity");
  const executableNo = calculateVwap(noBook.asks, quantity, "quantity");
  const completeSetCost = new Decimal(executableYes.averagePrice)
    .add(executableNo.averagePrice)
    .add(calculateTakerFee(1, executableYes.averagePrice, quote.feeRate))
    .add(calculateTakerFee(1, executableNo.averagePrice, quote.feeRate));
  const expectedEdge = new Decimal(1).minus(completeSetCost).toNumber();
  if (expectedEdge < config.signals.minArbitrageEdgePct) return undefined;

  return {
    id: crypto.randomUUID(),
    conditionId: market.conditionId,
    eventId: market.eventId,
    strategyType: "arbitrage",
    confidence: 0.99,
    expectedEdge,
    rationale: `Executable complete-set cost is ${completeSetCost.toFixed(4)} for a guaranteed $1.00 resolution payout.`,
    createdAt: new Date(),
    quoteCapturedAt: quote.capturedAt,
    legs: [
      { tokenId: yesBook.tokenId, outcome: "Yes", side: "buy", limitPrice: executableYes.worstPrice, quantity, notional: executableYes.notional, book: yesBook },
      { tokenId: noBook.tokenId, outcome: "No", side: "buy", limitPrice: executableNo.worstPrice, quantity, notional: executableNo.notional, book: noBook },
    ],
  };
}

export function buildTradeIntents(
  market: MarketCandidate,
  quote: MarketQuote,
  analysis: AnalysisResult,
  config: StrategyConfig,
  equity: number,
): TradeIntent[] {
  const intents: TradeIntent[] = [];
  if (config.execution.strategyMode !== "arbitrage") {
    const directional = directionalIntent(market, quote, analysis, config, equity);
    if (directional) intents.push(directional);
  }
  if (config.execution.strategyMode !== "single") {
    const arbitrage = arbitrageIntent(market, quote, config, equity);
    if (arbitrage) intents.push(arbitrage);
  }
  return intents.sort((left, right) => right.expectedEdge - left.expectedEdge);
}