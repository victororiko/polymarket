import { describe, expect, it } from "vitest";

import { defaultStrategyConfig } from "@/domain/config";
import type { RiskContext, TradeIntent } from "@/domain/types";

import { evaluateRisk } from "./risk";

const now = new Date("2026-07-17T12:00:00Z");
const intent: TradeIntent = {
  id: "intent",
  conditionId: "condition",
  eventId: "event",
  strategyType: "single",
  confidence: 0.8,
  expectedEdge: 0.1,
  rationale: "test",
  createdAt: now,
  quoteCapturedAt: now,
  legs: [{
    tokenId: "token",
    outcome: "Yes",
    side: "buy",
    limitPrice: 0.5,
    quantity: 50,
    notional: 25,
    book: { tokenId: "token", outcome: "Yes", bids: [], asks: [], timestamp: now },
  }],
};
const context: RiskContext = {
  now,
  mode: "paper",
  killSwitch: false,
  geoblockFresh: true,
  equity: 10_000,
  availableCash: 10_000,
  accountDataFresh: true,
  drawdownPct: 0,
  tradesToday: 0,
  dailyNotional: 0,
  dailyPnl: 0,
  monthlyPnl: 0,
  openPositions: 0,
  totalExposure: 0,
  marketExposure: 0,
  eventExposure: 0,
  correlatedExposure: 0,
  factorExposure: 0,
  entriesInMarket: 0,
  consecutiveLosses: 0,
};

describe("deterministic risk gate", () => {
  it("approves a fresh, bounded paper trade", () => {
    expect(evaluateRisk(intent, context, defaultStrategyConfig)).toEqual({
      approved: true,
      reasons: [],
      totalNotional: 25,
    });
  });

  it("rejects stale data and breached daily controls", () => {
    const result = evaluateRisk(
      { ...intent, quoteCapturedAt: new Date(now.getTime() - 120_000) },
      {
        ...context,
        tradesToday: defaultStrategyConfig.risk.maxTradesPerDay,
        dailyPnl: -defaultStrategyConfig.risk.dailyLossLimit,
      },
      defaultStrategyConfig,
    );

    expect(result.approved).toBe(false);
    expect(result.reasons).toContain("The executable quote is stale.");
    expect(result.reasons).toContain("The daily trade-count limit has been reached.");
    expect(result.reasons).toContain("The daily loss limit has been reached.");
  });

  it("requires positive geoblock confirmation for live execution", () => {
    const result = evaluateRisk(intent, { ...context, mode: "live", geoblockAllowed: false }, defaultStrategyConfig);
    expect(result.approved).toBe(false);
    expect(result.reasons[0]).toContain("geographic eligibility");
  });

  it("blocks entries at the emergency drawdown threshold", () => {
    const result = evaluateRisk(
      intent,
      { ...context, drawdownPct: defaultStrategyConfig.risk.emergencyDrawdownPct },
      defaultStrategyConfig,
    );
    expect(result.approved).toBe(false);
    expect(result.reasons).toContain("The emergency equity drawdown limit has been reached.");
  });
});