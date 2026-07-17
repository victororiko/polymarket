export interface BookLevel {
  price: number;
  size: number;
}

export interface OutcomeBook {
  tokenId: string;
  outcome: string;
  bids: BookLevel[];
  asks: BookLevel[];
  timestamp: Date;
}

export interface MarketCandidate {
  conditionId: string;
  eventId?: string;
  slug: string;
  question: string;
  description?: string;
  resolutionSource?: string;
  category?: string;
  outcomes: string[];
  tokenIds: string[];
  indicativePrices: number[];
  liquidity: number;
  volume24h: number;
  endDate?: Date;
  closeTime?: Date;
  resolutionRules?: string;
  resolutionRulesHash?: string;
  contractSnapshot?: Record<string, unknown>;
  factors?: string[];
  resolvedOutcome?: string;
  isResolved?: boolean;
  negRisk: boolean;
  tickSize: number;
  feesEnabled: boolean;
  feeRate: number;
  raw: Record<string, unknown>;
}

export interface MarketQuote {
  conditionId: string;
  books: OutcomeBook[];
  yesBid?: number;
  yesAsk?: number;
  noBid?: number;
  noAsk?: number;
  spread?: number;
  feeRate: number;
  capturedAt: Date;
}

export interface NewsEvidence {
  title: string;
  url: string;
  source?: string;
  summary: string;
  publishedAt?: Date;
}

export interface AnalysisResult {
  id: string;
  decision: "buy_yes" | "buy_no" | "arbitrage" | "hold" | "exit";
  confidence: number;
  fairProbability: number;
  sentiment: number;
  rationale: string;
  risks: string[];
  catalysts: string[];
  sourceUrls: string[];
  sourceAgreement: number;
  rulesAmbiguous: boolean;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs: number;
  raw: Record<string, unknown>;
}

export interface TradeLegIntent {
  tokenId: string;
  outcome: string;
  side: "buy" | "sell";
  limitPrice: number;
  quantity: number;
  notional: number;
  book: OutcomeBook;
}

export interface TradeIntent {
  id: string;
  analysisId?: string;
  conditionId: string;
  eventId?: string;
  strategyType: "single" | "arbitrage";
  confidence: number;
  expectedEdge: number;
  rationale: string;
  createdAt: Date;
  quoteCapturedAt: Date;
  legs: TradeLegIntent[];
}

export interface ExecutionFill {
  id: string;
  side: "buy" | "sell";
  price: number;
  quantity: number;
  notional: number;
  fee: number;
  filledAt: Date;
  externalFillId?: string;
  transactionHash?: string;
}

export interface RiskContext {
  now: Date;
  mode: "paper" | "live";
  killSwitch: boolean;
  geoblockAllowed?: boolean;
  geoblockFresh: boolean;
  equity: number;
  availableCash: number;
  accountDataFresh: boolean;
  drawdownPct: number;
  tradesToday: number;
  dailyNotional: number;
  dailyPnl: number;
  monthlyPnl: number;
  openPositions: number;
  totalExposure: number;
  marketExposure: number;
  eventExposure: number;
  correlatedExposure: number;
  factorExposure: number;
  scenarioFactor?: string;
  entriesInMarket: number;
  consecutiveLosses: number;
  lastLossAt?: Date;
}