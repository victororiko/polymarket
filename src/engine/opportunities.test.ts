import { describe, expect, it } from "vitest";

import { defaultStrategyConfig } from "@/domain/config";
import type { AnalysisResult, MarketCandidate, MarketQuote, OutcomeBook } from "@/domain/types";

import { buildTradeIntents } from "./opportunities";

const yesBook: OutcomeBook = {
  tokenId: "yes-token",
  outcome: "Yes",
  bids: [{ price: 0.4, size: 1_000 }],
  asks: [{ price: 0.42, size: 1_000 }],
  timestamp: new Date(),
};
const noBook: OutcomeBook = {
  tokenId: "no-token",
  outcome: "No",
  bids: [{ price: 0.55, size: 1_000 }],
  asks: [{ price: 0.57, size: 1_000 }],
  timestamp: new Date(),
};
const market: MarketCandidate = {
  conditionId: "condition",
  eventId: "event",
  slug: "market",
  question: "Will the event happen?",
  outcomes: ["Yes", "No"],
  tokenIds: ["yes-token", "no-token"],
  indicativePrices: [0.41, 0.56],
  liquidity: 10_000,
  volume24h: 20_000,
  negRisk: false,
  tickSize: 0.01,
  feesEnabled: false,
  feeRate: 0,
  raw: {},
};
const analysis: AnalysisResult = {
  id: "analysis",
  decision: "buy_yes",
  confidence: 0.8,
  fairProbability: 0.65,
  sentiment: 0.2,
  rationale: "Independent evidence supports a materially higher probability.",
  risks: [],
  catalysts: [],
  sourceUrls: [],
  sourceAgreement: 3,
  rulesAmbiguous: false,
  model: "glm-5.2",
  latencyMs: 100,
  raw: {},
};

describe("opportunity construction", () => {
  it("creates a directional intent only above confidence and net-edge thresholds", () => {
    const quote: MarketQuote = {
      conditionId: market.conditionId,
      books: [yesBook, noBook],
      yesBid: 0.4,
      yesAsk: 0.42,
      noBid: 0.55,
      noAsk: 0.57,
      feeRate: 0,
      capturedAt: new Date(),
    };
    const config = structuredClone(defaultStrategyConfig);
    config.execution.strategyMode = "single";

    const [intent] = buildTradeIntents(market, quote, analysis, config, 10_000);
    expect(intent.strategyType).toBe("single");
    expect(intent.legs[0].outcome).toBe("Yes");
    expect(intent.expectedEdge).toBeCloseTo(0.2216, 8);

    expect(buildTradeIntents(market, quote, { ...analysis, confidence: 0.59 }, config, 10_000)).toHaveLength(0);
    expect(buildTradeIntents(market, quote, { ...analysis, rulesAmbiguous: true }, config, 10_000)).toHaveLength(0);
  });

  it("rejects an all-or-none signal when executable depth cannot fill its size", () => {
    const config = structuredClone(defaultStrategyConfig);
    config.execution.strategyMode = "single";
    config.execution.partialFillPolicy = "all_or_none";
    const shallowYesBook = { ...yesBook, asks: [{ price: 0.42, size: 10 }] };
    const quote: MarketQuote = {
      conditionId: market.conditionId,
      books: [shallowYesBook, noBook],
      yesBid: 0.4,
      yesAsk: 0.42,
      noBid: 0.55,
      noAsk: 0.57,
      feeRate: 0,
      capturedAt: new Date(),
    };

    expect(buildTradeIntents(market, quote, analysis, config, 10_000)).toHaveLength(0);
  });

  it("detects executable complete-set arbitrage and sizes both legs equally", () => {
    const quote: MarketQuote = {
      conditionId: market.conditionId,
      books: [
        { ...yesBook, asks: [{ price: 0.45, size: 1_000 }] },
        { ...noBook, asks: [{ price: 0.52, size: 1_000 }] },
      ],
      yesAsk: 0.45,
      noAsk: 0.52,
      feeRate: 0,
      capturedAt: new Date(),
    };
    const config = structuredClone(defaultStrategyConfig);
    config.execution.strategyMode = "arbitrage";

    const [intent] = buildTradeIntents(market, quote, { ...analysis, decision: "hold" }, config, 10_000);
    expect(intent.strategyType).toBe("arbitrage");
    expect(intent.expectedEdge).toBeCloseTo(0.03, 8);
    expect(intent.legs).toHaveLength(2);
    expect(intent.legs[0].quantity).toBe(intent.legs[1].quantity);
  });
});