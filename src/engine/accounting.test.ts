import { describe, expect, it } from "vitest";

import { applyFill, applyOrderFill, calculateTakerFee, calculateVwap, markToMarket, type AccountingTradeState } from "./accounting";

const emptyTrade: AccountingTradeState = {
  quantity: 0,
  openQuantity: 0,
  averageEntryPrice: 0,
  entryNotional: 0,
  exitNotional: 0,
  grossRealizedPnl: 0,
  fees: 0,
  netRealizedPnl: 0,
  status: "open",
};

describe("prediction-market accounting", () => {
  it("matches Polymarket's taker fee curve", () => {
    expect(calculateTakerFee(100, 0.5, 0.07)).toBe(1.75);
    expect(calculateTakerFee(100, 0.3, 0.07)).toBeCloseTo(1.47, 8);
    expect(calculateTakerFee(100, 0.7, 0.07)).toBeCloseTo(1.47, 8);
  });

  it("calculates VWAP from executable depth", () => {
    const fill = calculateVwap(
      [
        { price: 0.5, size: 10 },
        { price: 0.6, size: 10 },
      ],
      7,
      "notional",
    );

    expect(fill.fullyFilled).toBe(true);
    expect(fill.notional).toBe(7);
    expect(fill.filledQuantity).toBeCloseTo(13.33333333, 8);
    expect(fill.averagePrice).toBeCloseTo(0.525, 8);
    expect(fill.worstPrice).toBe(0.6);
  });

  it("tracks weighted entries, partial exits, fees, and final realized P&L", () => {
    const firstEntry = applyFill(emptyTrade, {
      id: "fill-1",
      side: "buy",
      price: 0.4,
      quantity: 10,
      notional: 4,
      fee: 0.05,
      filledAt: new Date(),
    });
    const secondEntry = applyFill(firstEntry, {
      id: "fill-2",
      side: "buy",
      price: 0.6,
      quantity: 5,
      notional: 3,
      fee: 0.03,
      filledAt: new Date(),
    });
    const partialExit = applyFill(secondEntry, {
      id: "fill-3",
      side: "sell",
      price: 0.7,
      quantity: 6,
      notional: 4.2,
      fee: 0.02,
      filledAt: new Date(),
    });
    const finalExit = applyFill(partialExit, {
      id: "fill-4",
      side: "sell",
      price: 0.3,
      quantity: 9,
      notional: 2.7,
      fee: 0.1,
      filledAt: new Date(),
    });

    expect(secondEntry.averageEntryPrice).toBeCloseTo(7 / 15, 8);
    expect(partialExit.grossRealizedPnl).toBeCloseTo(1.4, 7);
    expect(partialExit.openQuantity).toBe(9);
    expect(finalExit.status).toBe("closed");
    expect(finalExit.grossRealizedPnl).toBeCloseTo(-0.1, 7);
    expect(finalExit.fees).toBeCloseTo(0.2, 8);
    expect(finalExit.netRealizedPnl).toBe(-0.30000005);
  });

  it("rejects an oversell and marks open inventory to executable bid", () => {
    expect(markToMarket(20, 0.4, 0.55)).toBe(3);
    expect(() =>
      applyFill({ ...emptyTrade, quantity: 2, openQuantity: 2, averageEntryPrice: 0.4 }, {
        id: "oversell",
        side: "sell",
        price: 0.5,
        quantity: 3,
        notional: 1.5,
        fee: 0,
        filledAt: new Date(),
      }),
    ).toThrow("cannot exceed");
  });
});

describe("cumulative order fill accounting", () => {
  it("accumulates quantity, weighted price, and fees across multiple fills", () => {
    const first = applyOrderFill(
      { requestedQuantity: 10, filledQuantity: 0, feePaid: 0 },
      { id: "of-1", side: "buy", price: 0.5, quantity: 4, notional: 2, fee: 0.1, filledAt: new Date() },
    );
    expect(first.filledQuantity).toBe(4);
    expect(first.averageFillPrice).toBeCloseTo(0.5, 8);
    expect(first.feePaid).toBeCloseTo(0.1, 8);
    expect(first.status).toBe("partially_filled");

    const second = applyOrderFill(
      first,
      { id: "of-2", side: "buy", price: 0.6, quantity: 6, notional: 3.6, fee: 0.2, filledAt: new Date() },
    );
    expect(second.filledQuantity).toBe(10);
    expect(second.averageFillPrice).toBeCloseTo(0.56, 8);
    expect(second.feePaid).toBeCloseTo(0.3, 8);
    expect(second.status).toBe("filled");
  });

  it("marks an order filled once the requested quantity is reached within tolerance", () => {
    const result = applyOrderFill(
      { requestedQuantity: 5, filledQuantity: 0, averageFillPrice: 0, feePaid: 0 },
      { id: "of-3", side: "buy", price: 0.42, quantity: 5, notional: 2.1, fee: 0.05, filledAt: new Date() },
    );
    expect(result.status).toBe("filled");
    expect(result.averageFillPrice).toBeCloseTo(0.42, 8);
  });
});