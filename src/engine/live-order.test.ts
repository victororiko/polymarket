import { Side, type SignedOrder } from "@polymarket/clob-client-v2";
import { describe, expect, it } from "vitest";

import {
  assertSupportedOrderVersion,
  getSignedOrderId,
  isRemoteFilled,
  isRemoteTerminalFailure,
  normalizeRemoteStatus,
} from "./live-order";

function makeSignedOrder(overrides: Partial<Record<string, unknown>> = {}): SignedOrder {
  return {
    salt: "123456789",
    maker: "0x1111111111111111111111111111111111111111",
    signer: "0x2222222222222222222222222222222222222222",
    tokenId: "71321045679252212594626385532706912750332728571942532289631379312455583992563",
    makerAmount: "1000000",
    takerAmount: "2000000",
    side: Side.BUY,
    signatureType: 0,
    timestamp: "1700000000",
    metadata: "0x0000000000000000000000000000000000000000000000000000000000000000",
    builder: "0x0000000000000000000000000000000000000000000000000000000000000000",
    expiration: "0",
    signature: "0xabc",
    ...overrides,
  } as unknown as SignedOrder;
}

describe("deterministic live order identity", () => {
  it("produces a stable EIP-712 order hash for identical inputs", () => {
    const order = makeSignedOrder();
    expect(getSignedOrderId(order, 3, false)).toBe(getSignedOrderId(order, 3, false));
    expect(getSignedOrderId(order, 3, false)).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("changes the hash when the signed payload changes", () => {
    const base = getSignedOrderId(makeSignedOrder(), 3, false);
    expect(getSignedOrderId(makeSignedOrder({ salt: "987654321" }), 3, false)).not.toBe(base);
    expect(getSignedOrderId(makeSignedOrder({ makerAmount: "1000001" }), 3, false)).not.toBe(base);
    expect(getSignedOrderId(makeSignedOrder({ side: Side.SELL }), 3, false)).not.toBe(base);
  });

  it("binds the hash to the exchange domain and contract", () => {
    const order = makeSignedOrder();
    const v3 = getSignedOrderId(order, 3, false);
    const v2 = getSignedOrderId(order, 2, false);
    const v2NegRisk = getSignedOrderId(order, 2, true);
    expect(v3).not.toBe(v2);
    expect(v2).not.toBe(v2NegRisk);
  });

  it("rejects unsupported order versions", () => {
    expect(() => assertSupportedOrderVersion(1)).toThrow(/version 2 or 3/);
    expect(() => assertSupportedOrderVersion(2)).not.toThrow();
    expect(() => assertSupportedOrderVersion(3)).not.toThrow();
  });
});

describe("remote status normalization", () => {
  it("normalizes casing and separators", () => {
    expect(normalizeRemoteStatus("CANCELLED")).toBe("cancelled");
    expect(normalizeRemoteStatus("Partially-Filled")).toBe("partially_filled");
    expect(normalizeRemoteStatus(undefined)).toBe("");
  });

  it("classifies terminal failures conservatively", () => {
    for (const status of ["cancelled", "CANCELED", "expired", "failed", "rejected", "unmatched"]) {
      expect(isRemoteTerminalFailure(status)).toBe(true);
    }
    for (const status of ["live", "matched", "filled", undefined]) {
      expect(isRemoteTerminalFailure(status)).toBe(false);
    }
  });

  it("only treats fully filled statuses as filled", () => {
    expect(isRemoteFilled("filled")).toBe(true);
    expect(isRemoteFilled("FULLY_FILLED")).toBe(true);
    expect(isRemoteFilled("partially_filled")).toBe(false);
    expect(isRemoteFilled("live")).toBe(false);
  });
});
