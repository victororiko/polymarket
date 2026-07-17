import type { StrategyConfig } from "@/domain/config";
import type { MarketCandidate, OutcomeBook, TradeIntent } from "@/domain/types";

export interface Broker {
  open(
    intent: TradeIntent,
    market: MarketCandidate,
    config: StrategyConfig,
    opportunityId: string,
    assertCanSubmit?: () => Promise<void>,
  ): Promise<string[]>;
  close(tradeId: string, book: OutcomeBook, reason: string, config: StrategyConfig): Promise<void>;
  reconcile(): Promise<void>;
  refreshBalance(): Promise<number>;
  heartbeat(): Promise<void>;
  cancelAll(): Promise<void>;
}