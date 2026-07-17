import Decimal from "decimal.js";

import type { BookLevel, ExecutionFill } from "@/domain/types";

export interface AccountingTradeState {
  quantity: number;
  openQuantity: number;
  averageEntryPrice: number;
  averageExitPrice?: number;
  entryNotional: number;
  exitNotional: number;
  grossRealizedPnl: number;
  fees: number;
  netRealizedPnl: number;
  status: "open" | "closed";
}

export interface VwapResult {
  requested: number;
  filledQuantity: number;
  notional: number;
  averagePrice: number;
  worstPrice: number;
  fullyFilled: boolean;
}

export interface AccountingOrderState {
  requestedQuantity: number;
  filledQuantity: number;
  averageFillPrice?: number;
  feePaid: number;
}

export interface AccountingOrderResult extends AccountingOrderState {
  status: "partially_filled" | "filled";
}

const value = (number: number) => new Decimal(number);
const output = (number: Decimal) => number.toDecimalPlaces(8).toNumber();

export function calculateTakerFee(quantity: number, price: number, feeRate: number): number {
  if (feeRate <= 0) return 0;
  return output(value(quantity).mul(feeRate).mul(price).mul(value(1).minus(price)));
}

export function calculateVwap(
  levels: BookLevel[],
  requested: number,
  requestUnit: "notional" | "quantity",
): VwapResult {
  let remaining = value(requested);
  let filledQuantity = value(0);
  let notional = value(0);
  let worstPrice = value(0);

  for (const level of levels) {
    if (remaining.lte(0)) break;
    if (level.price <= 0 || level.size <= 0) continue;

    const price = value(level.price);
    const availableQuantity = value(level.size);
    const desiredQuantity = requestUnit === "quantity" ? remaining : remaining.div(price);
    const levelFill = Decimal.min(availableQuantity, desiredQuantity);
    const levelNotional = levelFill.mul(price);

    filledQuantity = filledQuantity.add(levelFill);
    notional = notional.add(levelNotional);
    worstPrice = price;
    remaining = requestUnit === "quantity" ? remaining.minus(levelFill) : remaining.minus(levelNotional);
  }

  const averagePrice = filledQuantity.gt(0) ? notional.div(filledQuantity) : value(0);
  return {
    requested,
    filledQuantity: output(filledQuantity),
    notional: output(notional),
    averagePrice: output(averagePrice),
    worstPrice: output(worstPrice),
    fullyFilled: remaining.lte(0.00000001),
  };
}

export function applyFill(state: AccountingTradeState, fill: ExecutionFill): AccountingTradeState {
  const quantity = value(fill.quantity);
  const notional = value(fill.notional);
  const fee = value(fill.fee);
  const existingFees = value(state.fees);
  const grossRealized = value(state.grossRealizedPnl);

  if (fill.side === "buy") {
    const oldOpenQuantity = value(state.openQuantity);
    const newOpenQuantity = oldOpenQuantity.add(quantity);
    const weightedEntry = oldOpenQuantity
      .mul(state.averageEntryPrice)
      .add(notional)
      .div(newOpenQuantity);
    const totalFees = existingFees.add(fee);

    return {
      ...state,
      quantity: output(value(state.quantity).add(quantity)),
      openQuantity: output(newOpenQuantity),
      averageEntryPrice: output(weightedEntry),
      entryNotional: output(value(state.entryNotional).add(notional)),
      fees: output(totalFees),
      netRealizedPnl: output(grossRealized.minus(totalFees)),
      status: "open",
    };
  }

  if (quantity.gt(state.openQuantity)) {
    throw new Error("A closing fill cannot exceed the open quantity.");
  }

  const previouslyClosed = value(state.quantity).minus(state.openQuantity);
  const totalClosed = previouslyClosed.add(quantity);
  const averageExitPrice = totalClosed.gt(0)
    ? previouslyClosed
        .mul(state.averageExitPrice ?? 0)
        .add(notional)
        .div(totalClosed)
    : value(0);
  const fillGrossPnl = value(fill.price).minus(state.averageEntryPrice).mul(quantity);
  const updatedGross = grossRealized.add(fillGrossPnl);
  const totalFees = existingFees.add(fee);
  const openQuantity = value(state.openQuantity).minus(quantity);

  return {
    ...state,
    openQuantity: output(openQuantity),
    averageExitPrice: output(averageExitPrice),
    exitNotional: output(value(state.exitNotional).add(notional)),
    grossRealizedPnl: output(updatedGross),
    fees: output(totalFees),
    netRealizedPnl: output(updatedGross.minus(totalFees)),
    status: openQuantity.lte(0) ? "closed" : "open",
  };
}

export function markToMarket(openQuantity: number, entryPrice: number, currentBid: number): number {
  return output(value(currentBid).minus(entryPrice).mul(openQuantity));
}

export function applyOrderFill(
  state: AccountingOrderState,
  fill: ExecutionFill,
): AccountingOrderResult {
  const previousQuantity = value(state.filledQuantity);
  const fillQuantity = value(fill.quantity);
  const nextQuantity = previousQuantity.add(fillQuantity);
  const weightedPrice = nextQuantity.gt(0)
    ? previousQuantity
        .mul(state.averageFillPrice ?? 0)
        .add(fillQuantity.mul(fill.price))
        .div(nextQuantity)
    : value(0);
  const filled = nextQuantity.gte(value(state.requestedQuantity).minus(0.00000001));

  return {
    requestedQuantity: state.requestedQuantity,
    filledQuantity: output(nextQuantity),
    averageFillPrice: output(weightedPrice),
    feePaid: output(value(state.feePaid).add(fill.fee)),
    status: filled ? "filled" : "partially_filled",
  };
}