import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import type { StrategyConfig } from "@/domain/config";

const money = (name: string) => numeric(name, { precision: 24, scale: 8, mode: "number" });
const probability = (name: string) => numeric(name, { precision: 12, scale: 8, mode: "number" });

export const engineStatusEnum = pgEnum("engine_status", ["stopped", "starting", "running", "paused", "error"]);
export const executionModeEnum = pgEnum("execution_mode", ["paper", "live"]);
export const strategyTypeEnum = pgEnum("strategy_type", ["single", "arbitrage"]);
export const decisionEnum = pgEnum("analysis_decision", ["buy_yes", "buy_no", "arbitrage", "hold", "exit"]);
export const opportunityStatusEnum = pgEnum("opportunity_status", ["new", "pending_approval", "approved", "rejected", "executed", "expired"]);
export const orderSideEnum = pgEnum("order_side", ["buy", "sell"]);
export const orderStatusEnum = pgEnum("order_status", ["pending", "live", "partially_filled", "filled", "cancelled", "rejected", "failed"]);
export const tradeStatusEnum = pgEnum("trade_status", ["pending", "open", "closing", "closed", "failed"]);
export const logLevelEnum = pgEnum("log_level", ["debug", "info", "warn", "error", "critical"]);
export const settlementStatusEnum = pgEnum("settlement_status", ["trading", "closed", "proposed", "disputed", "finalized", "redeemable", "redeemed"]);
export const sourceClassEnum = pgEnum("source_class", ["primary", "official", "reputable", "secondary", "social", "aggregator", "unknown"]);
export const evidenceStanceEnum = pgEnum("evidence_stance", ["supports", "refutes", "neutral", "unrelated"]);
export const alertSeverityEnum = pgEnum("alert_severity", ["info", "warning", "critical"]);
export const alertStatusEnum = pgEnum("alert_status", ["open", "acknowledged", "resolved"]);

export const configurations = pgTable(
  "configurations",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    version: integer("version").notNull().default(1),
    isActive: boolean("is_active").notNull().default(false),
    settings: jsonb("settings").$type<StrategyConfig>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("configurations_active_idx").on(table.isActive).where(sql`${table.isActive} = true`)],
);

export const engineState = pgTable("engine_state", {
  id: text("id").primaryKey().default("primary"),
  status: engineStatusEnum("status").notNull().default("stopped"),
  desiredStatus: engineStatusEnum("desired_status").notNull().default("stopped"),
  mode: executionModeEnum("mode").notNull().default("paper"),
  cycle: bigint("cycle", { mode: "number" }).notNull().default(0),
  cycleLeaseId: text("cycle_lease_id"),
  cycleLeaseUntil: timestamp("cycle_lease_until", { withTimezone: true }),
  processId: integer("process_id"),
  lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }),
  lastScanAt: timestamp("last_scan_at", { withTimezone: true }),
  startedAt: timestamp("started_at", { withTimezone: true }),
  stoppedAt: timestamp("stopped_at", { withTimezone: true }),
  lastError: text("last_error"),
  killSwitch: boolean("kill_switch").notNull().default(false),
  geoblockAllowed: boolean("geoblock_allowed"),
  geoblockCountry: text("geoblock_country"),
  geoblockCheckedAt: timestamp("geoblock_checked_at", { withTimezone: true }),
  paperCash: money("paper_cash").notNull().default(10_000),
  liveCash: money("live_cash"),
  lastLiveBalanceAt: timestamp("last_live_balance_at", { withTimezone: true }),
  liveTokenValue: money("live_token_value"),
  pendingSettlementValue: money("pending_settlement_value").notNull().default(0),
  reconciliationOk: boolean("reconciliation_ok").notNull().default(true),
  reconciliationCheckedAt: timestamp("reconciliation_checked_at", { withTimezone: true }),
  reconciliationDrift: jsonb("reconciliation_drift").$type<Record<string, unknown>>(),
  degradedMode: boolean("degraded_mode").notNull().default(false),
  aiCircuitState: text("ai_circuit_state").notNull().default("closed"),
  aiCircuitOpenedAt: timestamp("ai_circuit_opened_at", { withTimezone: true }),
  aiFailureStreak: integer("ai_failure_streak").notNull().default(0),
  cycleFailureStreak: integer("cycle_failure_streak").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const markets = pgTable(
  "markets",
  {
    conditionId: text("condition_id").primaryKey(),
    eventId: text("event_id"),
    slug: text("slug").notNull(),
    question: text("question").notNull(),
    description: text("description"),
    resolutionSource: text("resolution_source"),
    category: text("category"),
    outcomes: jsonb("outcomes").$type<string[]>().notNull(),
    tokenIds: jsonb("token_ids").$type<string[]>().notNull(),
    active: boolean("active").notNull().default(true),
    closed: boolean("closed").notNull().default(false),
    enableOrderBook: boolean("enable_order_book").notNull().default(true),
    negRisk: boolean("neg_risk").notNull().default(false),
    feesEnabled: boolean("fees_enabled").notNull().default(false),
    tickSize: probability("tick_size").notNull().default(0.01),
    feeRate: probability("fee_rate").notNull().default(0),
    liquidity: money("liquidity").notNull().default(0),
    volume24h: money("volume_24h").notNull().default(0),
    endDate: timestamp("end_date", { withTimezone: true }),
    closeTime: timestamp("close_time", { withTimezone: true }),
    resolutionRules: text("resolution_rules"),
    resolutionRulesHash: text("resolution_rules_hash"),
    resolutionContractVersion: integer("resolution_contract_version").notNull().default(1),
    contractSnapshot: jsonb("contract_snapshot").$type<Record<string, unknown>>(),
    factors: jsonb("factors").$type<string[]>().notNull().default([]),
    settlementStatus: settlementStatusEnum("settlement_status").notNull().default("trading"),
    resolvedOutcome: text("resolved_outcome"),
    resolvedProbability: probability("resolved_probability"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    finalizedAt: timestamp("finalized_at", { withTimezone: true }),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    tombstonedAt: timestamp("tombstoned_at", { withTimezone: true }),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }).notNull().defaultNow(),
    raw: jsonb("raw").$type<Record<string, unknown>>(),
  },
  (table) => [
    index("markets_active_liquidity_idx").on(table.active, table.liquidity),
    index("markets_event_idx").on(table.eventId),
    index("markets_settlement_idx").on(table.settlementStatus),
    index("markets_end_date_idx").on(table.endDate),
    uniqueIndex("markets_slug_idx").on(table.slug),
  ],
);

export const marketSnapshots = pgTable(
  "market_snapshots",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    conditionId: text("condition_id").notNull().references(() => markets.conditionId, { onDelete: "cascade" }),
    yesBid: probability("yes_bid"),
    yesAsk: probability("yes_ask"),
    noBid: probability("no_bid"),
    noAsk: probability("no_ask"),
    spread: probability("spread"),
    liquidity: money("liquidity"),
    volume24h: money("volume_24h"),
    book: jsonb("book").$type<Record<string, unknown>>(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("market_snapshots_market_time_idx").on(table.conditionId, table.capturedAt)],
);

export const newsItems = pgTable(
  "news_items",
  {
    id: text("id").primaryKey(),
    conditionId: text("condition_id").references(() => markets.conditionId, { onDelete: "cascade" }),
    title: text("title").notNull(),
    url: text("url").notNull(),
    source: text("source"),
    summary: text("summary"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    sentiment: probability("sentiment"),
    relevance: probability("relevance"),
    sourceClass: sourceClassEnum("source_class").notNull().default("unknown"),
    contentHash: text("content_hash"),
    snapshot: text("snapshot"),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }),
    raw: jsonb("raw").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("news_items_url_idx").on(table.url), index("news_items_market_time_idx").on(table.conditionId, table.publishedAt)],
);

export const analyses = pgTable(
  "analyses",
  {
    id: text("id").primaryKey(),
    conditionId: text("condition_id").notNull().references(() => markets.conditionId, { onDelete: "cascade" }),
    model: text("model").notNull(),
    strategyType: strategyTypeEnum("strategy_type").notNull(),
    decision: decisionEnum("decision").notNull(),
    confidence: probability("confidence").notNull(),
    fairProbability: probability("fair_probability"),
    marketProbability: probability("market_probability"),
    expectedEdge: probability("expected_edge"),
    sentiment: probability("sentiment"),
    rationale: text("rationale").notNull(),
    risks: jsonb("risks").$type<string[]>().notNull().default([]),
    catalysts: jsonb("catalysts").$type<string[]>().notNull().default([]),
    sourceUrls: jsonb("source_urls").$type<string[]>().notNull().default([]),
    promptHash: text("prompt_hash"),
    inputHash: text("input_hash"),
    provider: text("provider"),
    attempts: integer("attempts").notNull().default(1),
    degraded: boolean("degraded").notNull().default(false),
    evidenceCount: integer("evidence_count").notNull().default(0),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    latencyMs: integer("latency_ms"),
    raw: jsonb("raw").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("analyses_market_time_idx").on(table.conditionId, table.createdAt),
    index("analyses_confidence_idx").on(table.confidence),
    index("analyses_input_hash_idx").on(table.conditionId, table.inputHash),
  ],
);

export const opportunities = pgTable(
  "opportunities",
  {
    id: text("id").primaryKey(),
    analysisId: text("analysis_id").references(() => analyses.id, { onDelete: "set null" }),
    conditionId: text("condition_id").notNull().references(() => markets.conditionId, { onDelete: "cascade" }),
    strategyType: strategyTypeEnum("strategy_type").notNull(),
    status: opportunityStatusEnum("status").notNull().default("new"),
    outcome: text("outcome").notNull(),
    tokenId: text("token_id"),
    confidence: probability("confidence").notNull(),
    expectedEdge: probability("expected_edge").notNull(),
    entryPrice: probability("entry_price").notNull(),
    suggestedAmount: money("suggested_amount").notNull(),
    fairProbability: probability("fair_probability"),
    marketProbability: probability("market_probability"),
    horizonBucket: text("horizon_bucket"),
    resolvesAt: timestamp("resolves_at", { withTimezone: true }),
    capitalDurationDays: money("capital_duration_days"),
    annualizedEdge: probability("annualized_edge"),
    executionMode: text("execution_mode").notNull().default("autonomous"),
    approvedBy: text("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    approvalNote: text("approval_note"),
    decisionEnvelopeId: text("decision_envelope_id"),
    riskReasons: jsonb("risk_reasons").$type<string[]>().notNull().default([]),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    rejectionReason: text("rejection_reason"),
    legs: jsonb("legs").$type<Array<Record<string, unknown>>>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("opportunities_status_time_idx").on(table.status, table.createdAt), index("opportunities_market_idx").on(table.conditionId)],
);

export const trades = pgTable(
  "trades",
  {
    id: text("id").primaryKey(),
    opportunityId: text("opportunity_id").references(() => opportunities.id, { onDelete: "set null" }),
    analysisId: text("analysis_id").references(() => analyses.id, { onDelete: "set null" }),
    conditionId: text("condition_id").notNull().references(() => markets.conditionId, { onDelete: "restrict" }),
    strategyType: strategyTypeEnum("strategy_type").notNull(),
    mode: executionModeEnum("mode").notNull(),
    status: tradeStatusEnum("status").notNull().default("open"),
    outcome: text("outcome").notNull(),
    tokenId: text("token_id"),
    quantity: money("quantity").notNull().default(0),
    openQuantity: money("open_quantity").notNull().default(0),
    averageEntryPrice: probability("average_entry_price").notNull().default(0),
    averageExitPrice: probability("average_exit_price"),
    reservedNotional: money("reserved_notional").notNull().default(0),
    entryNotional: money("entry_notional").notNull().default(0),
    exitNotional: money("exit_notional").notNull().default(0),
    grossRealizedPnl: money("gross_realized_pnl").notNull().default(0),
    fees: money("fees").notNull().default(0),
    netRealizedPnl: money("net_realized_pnl").notNull().default(0),
    unrealizedPnl: money("unrealized_pnl").notNull().default(0),
    highestPrice: probability("highest_price"),
    entryConfidence: probability("entry_confidence").notNull(),
    closeReason: text("close_reason"),
    settlementStatus: settlementStatusEnum("settlement_status").notNull().default("trading"),
    resolvedOutcome: text("resolved_outcome"),
    settlementPnl: money("settlement_pnl").notNull().default(0),
    redeemedAt: timestamp("redeemed_at", { withTimezone: true }),
    resolvesAt: timestamp("resolves_at", { withTimezone: true }),
    capitalDurationDays: money("capital_duration_days"),
    stopLossPrice: probability("stop_loss_price"),
    targetPrice: probability("target_price"),
    currentBid: probability("current_bid"),
    markedAt: timestamp("marked_at", { withTimezone: true }),
    decisionEnvelopeId: text("decision_envelope_id"),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("trades_status_time_idx").on(table.status, table.openedAt), index("trades_market_idx").on(table.conditionId), index("trades_closed_time_idx").on(table.closedAt)],
);

export const orders = pgTable(
  "orders",
  {
    id: text("id").primaryKey(),
    tradeId: text("trade_id").references(() => trades.id, { onDelete: "cascade" }),
    conditionId: text("condition_id").notNull().references(() => markets.conditionId, { onDelete: "restrict" }),
    externalOrderId: text("external_order_id"),
    clientOrderId: text("client_order_id").notNull(),
    tokenId: text("token_id").notNull(),
    outcome: text("outcome").notNull(),
    side: orderSideEnum("side").notNull(),
    orderType: text("order_type").notNull(),
    status: orderStatusEnum("status").notNull().default("pending"),
    mode: executionModeEnum("mode").notNull(),
    limitPrice: probability("limit_price").notNull(),
    requestedQuantity: money("requested_quantity").notNull(),
    filledQuantity: money("filled_quantity").notNull().default(0),
    averageFillPrice: probability("average_fill_price"),
    feePaid: money("fee_paid").notNull().default(0),
    error: text("error"),
    raw: jsonb("raw").$type<Record<string, unknown>>(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("orders_client_id_idx").on(table.clientOrderId), uniqueIndex("orders_external_id_idx").on(table.externalOrderId), index("orders_trade_idx").on(table.tradeId), index("orders_status_idx").on(table.status)],
);

export const fills = pgTable(
  "fills",
  {
    id: text("id").primaryKey(),
    orderId: text("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
    tradeId: text("trade_id").notNull().references(() => trades.id, { onDelete: "cascade" }),
    externalFillId: text("external_fill_id"),
    side: orderSideEnum("side").notNull(),
    price: probability("price").notNull(),
    quantity: money("quantity").notNull(),
    notional: money("notional").notNull(),
    fee: money("fee").notNull().default(0),
    transactionHash: text("transaction_hash"),
    filledAt: timestamp("filled_at", { withTimezone: true }).notNull().defaultNow(),
    raw: jsonb("raw").$type<Record<string, unknown>>(),
  },
  (table) => [uniqueIndex("fills_external_id_idx").on(table.externalFillId), index("fills_trade_time_idx").on(table.tradeId, table.filledAt)],
);

export const equitySnapshots = pgTable(
  "equity_snapshots",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    mode: executionModeEnum("mode").notNull(),
    cash: money("cash").notNull(),
    exposure: money("exposure").notNull(),
    unrealizedPnl: money("unrealized_pnl").notNull(),
    realizedPnl: money("realized_pnl").notNull(),
    fees: money("fees").notNull(),
    equity: money("equity").notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("equity_snapshots_mode_time_idx").on(table.mode, table.capturedAt)],
);

export const activityLogs = pgTable(
  "activity_logs",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    level: logLevelEnum("level").notNull().default("info"),
    eventType: text("event_type").notNull(),
    message: text("message").notNull(),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    context: jsonb("context").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("activity_logs_time_idx").on(table.createdAt), index("activity_logs_type_idx").on(table.eventType)],
);

export const analysisEvidence = pgTable(
  "analysis_evidence",
  {
    id: text("id").primaryKey(),
    analysisId: text("analysis_id").notNull().references(() => analyses.id, { onDelete: "cascade" }),
    conditionId: text("condition_id").notNull(),
    url: text("url").notNull(),
    title: text("title"),
    source: text("source"),
    sourceClass: sourceClassEnum("source_class").notNull().default("unknown"),
    stance: evidenceStanceEnum("stance").notNull().default("neutral"),
    cited: boolean("cited").notNull().default(false),
    verified: boolean("verified").notNull().default(false),
    contentHash: text("content_hash"),
    snapshot: text("snapshot"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("analysis_evidence_analysis_idx").on(table.analysisId),
    index("analysis_evidence_market_idx").on(table.conditionId),
  ],
);

export const decisionEnvelopes = pgTable(
  "decision_envelopes",
  {
    id: text("id").primaryKey(),
    opportunityId: text("opportunity_id"),
    conditionId: text("condition_id").notNull(),
    analysisId: text("analysis_id"),
    strategyType: strategyTypeEnum("strategy_type").notNull(),
    mode: executionModeEnum("mode").notNull(),
    configId: text("config_id"),
    configVersion: integer("config_version"),
    configHash: text("config_hash"),
    buildId: text("build_id"),
    model: text("model"),
    modelParams: jsonb("model_params").$type<Record<string, unknown>>(),
    promptHash: text("prompt_hash"),
    inputHash: text("input_hash"),
    evidenceIds: jsonb("evidence_ids").$type<string[]>().notNull().default([]),
    bookSnapshot: jsonb("book_snapshot").$type<Record<string, unknown>>(),
    riskContext: jsonb("risk_context").$type<Record<string, unknown>>(),
    riskResult: jsonb("risk_result").$type<Record<string, unknown>>(),
    approval: jsonb("approval").$type<Record<string, unknown>>(),
    signedOrderIds: jsonb("signed_order_ids").$type<string[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("decision_envelopes_market_idx").on(table.conditionId),
    index("decision_envelopes_opportunity_idx").on(table.opportunityId),
  ],
);

export const cycleReports = pgTable(
  "cycle_reports",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    cycle: bigint("cycle", { mode: "number" }).notNull().default(0),
    mode: executionModeEnum("mode").notNull(),
    discovered: integer("discovered").notNull().default(0),
    horizonExcluded: integer("horizon_excluded").notNull().default(0),
    liquidityExcluded: integer("liquidity_excluded").notNull().default(0),
    categoryExcluded: integer("category_excluded").notNull().default(0),
    watchlistExcluded: integer("watchlist_excluded").notNull().default(0),
    quoteFailed: integer("quote_failed").notNull().default(0),
    analyzed: integer("analyzed").notNull().default(0),
    analysisReused: integer("analysis_reused").notNull().default(0),
    analysisFailed: integer("analysis_failed").notNull().default(0),
    opportunities: integer("opportunities").notNull().default(0),
    approved: integer("approved").notNull().default(0),
    pendingApproval: integer("pending_approval").notNull().default(0),
    rejected: integer("rejected").notNull().default(0),
    executed: integer("executed").notNull().default(0),
    degraded: boolean("degraded").notNull().default(false),
    durationMs: integer("duration_ms").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("cycle_reports_time_idx").on(table.createdAt)],
);

export const watchlist = pgTable(
  "watchlist",
  {
    id: text("id").primaryKey(),
    conditionId: text("condition_id").notNull(),
    kind: text("kind").notNull().default("pin"),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("watchlist_condition_kind_idx").on(table.conditionId, table.kind)],
);

export const alertChannels = pgTable(
  "alert_channels",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    type: text("type").notNull().default("webhook"),
    target: text("target").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    minSeverity: alertSeverityEnum("min_severity").notNull().default("warning"),
    events: jsonb("events").$type<string[]>().notNull().default([]),
    lastDeliveryAt: timestamp("last_delivery_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
);

export const alertEvents = pgTable(
  "alert_events",
  {
    id: text("id").primaryKey(),
    dedupKey: text("dedup_key").notNull(),
    severity: alertSeverityEnum("severity").notNull().default("warning"),
    type: text("type").notNull(),
    title: text("title").notNull(),
    message: text("message").notNull(),
    context: jsonb("context").$type<Record<string, unknown>>(),
    status: alertStatusEnum("status").notNull().default("open"),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    acknowledgedBy: text("acknowledged_by"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    deliveredChannels: jsonb("delivered_channels").$type<string[]>().notNull().default([]),
    deliveryError: text("delivery_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("alert_events_status_time_idx").on(table.status, table.createdAt),
    uniqueIndex("alert_events_open_dedup_idx").on(table.dedupKey).where(sql`${table.status} = 'open'`),
  ],
);

export const configVersions = pgTable(
  "config_versions",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    configId: text("config_id").notNull(),
    version: integer("version").notNull(),
    name: text("name").notNull(),
    settings: jsonb("settings").$type<StrategyConfig>().notNull(),
    configHash: text("config_hash").notNull(),
    changedBy: text("changed_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("config_versions_id_version_idx").on(table.configId, table.version)],
);