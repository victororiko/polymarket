import {
  Chain,
  Side,
  getContractConfig,
  isV2Order,
  type SignedOrder,
} from "@polymarket/clob-client-v2";
import { hashTypedData, type Address, type Hex } from "viem";

export type SupportedOrderVersion = 2 | 3;

const orderTypes = {
  Order: [
    { name: "salt", type: "uint256" },
    { name: "maker", type: "address" },
    { name: "signer", type: "address" },
    { name: "tokenId", type: "uint256" },
    { name: "makerAmount", type: "uint256" },
    { name: "takerAmount", type: "uint256" },
    { name: "side", type: "uint8" },
    { name: "signatureType", type: "uint8" },
    { name: "timestamp", type: "uint256" },
    { name: "metadata", type: "bytes32" },
    { name: "builder", type: "bytes32" },
  ],
} as const;

export function assertSupportedOrderVersion(version: number): asserts version is SupportedOrderVersion {
  if (version !== 2 && version !== 3) {
    throw new Error(`Live execution requires CLOB order version 2 or 3; exchange reported ${version}.`);
  }
}

export function getSignedOrderId(
  signedOrder: SignedOrder,
  version: SupportedOrderVersion,
  negRisk: boolean,
): string {
  if (!isV2Order(signedOrder)) {
    throw new Error("Live execution requires a v2/v3 signed order payload.");
  }

  const contracts = getContractConfig(Chain.POLYGON);
  const verifyingContract = version === 3
    ? contracts.exchangeV3
    : negRisk
      ? contracts.negRiskExchangeV2
      : contracts.exchangeV2;

  return hashTypedData({
    domain: {
      name: "Polymarket CTF Exchange",
      version: String(version),
      chainId: Chain.POLYGON,
      verifyingContract: verifyingContract as Address,
    },
    types: orderTypes,
    primaryType: "Order",
    message: {
      salt: BigInt(signedOrder.salt),
      maker: signedOrder.maker as Address,
      signer: signedOrder.signer as Address,
      tokenId: BigInt(signedOrder.tokenId),
      makerAmount: BigInt(signedOrder.makerAmount),
      takerAmount: BigInt(signedOrder.takerAmount),
      side: signedOrder.side === Side.BUY ? 0 : 1,
      signatureType: signedOrder.signatureType,
      timestamp: BigInt(signedOrder.timestamp),
      metadata: signedOrder.metadata as Hex,
      builder: signedOrder.builder as Hex,
    },
  });
}

export function normalizeRemoteStatus(status: string | undefined): string {
  return status?.trim().toLowerCase().replaceAll("-", "_") ?? "";
}

export function isRemoteTerminalFailure(status: string | undefined): boolean {
  return [
    "cancelled",
    "canceled",
    "expired",
    "failed",
    "rejected",
    "unmatched",
  ].includes(normalizeRemoteStatus(status));
}

export function isRemoteFilled(status: string | undefined): boolean {
  return ["filled", "fully_filled"].includes(normalizeRemoteStatus(status));
}