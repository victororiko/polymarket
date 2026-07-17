CREATE TYPE "public"."analysis_decision" AS ENUM('buy_yes', 'buy_no', 'arbitrage', 'hold', 'exit');--> statement-breakpoint
CREATE TYPE "public"."engine_status" AS ENUM('stopped', 'starting', 'running', 'paused', 'error');--> statement-breakpoint
CREATE TYPE "public"."execution_mode" AS ENUM('paper', 'live');--> statement-breakpoint
CREATE TYPE "public"."log_level" AS ENUM('debug', 'info', 'warn', 'error', 'critical');--> statement-breakpoint
CREATE TYPE "public"."opportunity_status" AS ENUM('new', 'approved', 'rejected', 'executed', 'expired');--> statement-breakpoint
CREATE TYPE "public"."order_side" AS ENUM('buy', 'sell');--> statement-breakpoint
CREATE TYPE "public"."order_status" AS ENUM('pending', 'live', 'partially_filled', 'filled', 'cancelled', 'rejected', 'failed');--> statement-breakpoint
CREATE TYPE "public"."strategy_type" AS ENUM('single', 'arbitrage');--> statement-breakpoint
CREATE TYPE "public"."trade_status" AS ENUM('open', 'closing', 'closed', 'failed');--> statement-breakpoint
CREATE TABLE "activity_logs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "activity_logs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"level" "log_level" DEFAULT 'info' NOT NULL,
	"event_type" text NOT NULL,
	"message" text NOT NULL,
	"entity_type" text,
	"entity_id" text,
	"context" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analyses" (
	"id" text PRIMARY KEY NOT NULL,
	"condition_id" text NOT NULL,
	"model" text NOT NULL,
	"strategy_type" "strategy_type" NOT NULL,
	"decision" "analysis_decision" NOT NULL,
	"confidence" numeric(12, 8) NOT NULL,
	"fair_probability" numeric(12, 8),
	"market_probability" numeric(12, 8),
	"expected_edge" numeric(12, 8),
	"sentiment" numeric(12, 8),
	"rationale" text NOT NULL,
	"risks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"catalysts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source_urls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"prompt_hash" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"latency_ms" integer,
	"raw" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "configurations" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"is_active" boolean DEFAULT false NOT NULL,
	"settings" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "engine_state" (
	"id" text PRIMARY KEY DEFAULT 'primary' NOT NULL,
	"status" "engine_status" DEFAULT 'stopped' NOT NULL,
	"desired_status" "engine_status" DEFAULT 'stopped' NOT NULL,
	"mode" "execution_mode" DEFAULT 'paper' NOT NULL,
	"cycle" bigint DEFAULT 0 NOT NULL,
	"process_id" integer,
	"last_heartbeat_at" timestamp with time zone,
	"last_scan_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"stopped_at" timestamp with time zone,
	"last_error" text,
	"kill_switch" boolean DEFAULT false NOT NULL,
	"geoblock_allowed" boolean,
	"geoblock_country" text,
	"paper_cash" numeric(24, 8) DEFAULT 10000 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "equity_snapshots" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "equity_snapshots_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"mode" "execution_mode" NOT NULL,
	"cash" numeric(24, 8) NOT NULL,
	"exposure" numeric(24, 8) NOT NULL,
	"unrealized_pnl" numeric(24, 8) NOT NULL,
	"realized_pnl" numeric(24, 8) NOT NULL,
	"fees" numeric(24, 8) NOT NULL,
	"equity" numeric(24, 8) NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fills" (
	"id" text PRIMARY KEY NOT NULL,
	"order_id" text NOT NULL,
	"trade_id" text NOT NULL,
	"external_fill_id" text,
	"side" "order_side" NOT NULL,
	"price" numeric(12, 8) NOT NULL,
	"quantity" numeric(24, 8) NOT NULL,
	"notional" numeric(24, 8) NOT NULL,
	"fee" numeric(24, 8) DEFAULT 0 NOT NULL,
	"transaction_hash" text,
	"filled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"raw" jsonb
);
--> statement-breakpoint
CREATE TABLE "market_snapshots" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "market_snapshots_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"condition_id" text NOT NULL,
	"yes_bid" numeric(12, 8),
	"yes_ask" numeric(12, 8),
	"no_bid" numeric(12, 8),
	"no_ask" numeric(12, 8),
	"spread" numeric(12, 8),
	"liquidity" numeric(24, 8),
	"volume_24h" numeric(24, 8),
	"book" jsonb,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "markets" (
	"condition_id" text PRIMARY KEY NOT NULL,
	"event_id" text,
	"slug" text NOT NULL,
	"question" text NOT NULL,
	"description" text,
	"resolution_source" text,
	"category" text,
	"outcomes" jsonb NOT NULL,
	"token_ids" jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"closed" boolean DEFAULT false NOT NULL,
	"enable_order_book" boolean DEFAULT true NOT NULL,
	"neg_risk" boolean DEFAULT false NOT NULL,
	"fees_enabled" boolean DEFAULT false NOT NULL,
	"tick_size" numeric(12, 8) DEFAULT 0.01 NOT NULL,
	"fee_rate" numeric(12, 8) DEFAULT 0 NOT NULL,
	"liquidity" numeric(24, 8) DEFAULT 0 NOT NULL,
	"volume_24h" numeric(24, 8) DEFAULT 0 NOT NULL,
	"end_date" timestamp with time zone,
	"last_synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"raw" jsonb
);
--> statement-breakpoint
CREATE TABLE "news_items" (
	"id" text PRIMARY KEY NOT NULL,
	"condition_id" text,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"source" text,
	"summary" text,
	"published_at" timestamp with time zone,
	"sentiment" numeric(12, 8),
	"relevance" numeric(12, 8),
	"raw" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "opportunities" (
	"id" text PRIMARY KEY NOT NULL,
	"analysis_id" text,
	"condition_id" text NOT NULL,
	"strategy_type" "strategy_type" NOT NULL,
	"status" "opportunity_status" DEFAULT 'new' NOT NULL,
	"outcome" text NOT NULL,
	"token_id" text,
	"confidence" numeric(12, 8) NOT NULL,
	"expected_edge" numeric(12, 8) NOT NULL,
	"entry_price" numeric(12, 8) NOT NULL,
	"suggested_amount" numeric(24, 8) NOT NULL,
	"expires_at" timestamp with time zone,
	"rejection_reason" text,
	"legs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" text PRIMARY KEY NOT NULL,
	"trade_id" text,
	"condition_id" text NOT NULL,
	"external_order_id" text,
	"client_order_id" text NOT NULL,
	"token_id" text NOT NULL,
	"outcome" text NOT NULL,
	"side" "order_side" NOT NULL,
	"order_type" text NOT NULL,
	"status" "order_status" DEFAULT 'pending' NOT NULL,
	"mode" "execution_mode" NOT NULL,
	"limit_price" numeric(12, 8) NOT NULL,
	"requested_quantity" numeric(24, 8) NOT NULL,
	"filled_quantity" numeric(24, 8) DEFAULT 0 NOT NULL,
	"average_fill_price" numeric(12, 8),
	"fee_paid" numeric(24, 8) DEFAULT 0 NOT NULL,
	"error" text,
	"raw" jsonb,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trades" (
	"id" text PRIMARY KEY NOT NULL,
	"opportunity_id" text,
	"analysis_id" text,
	"condition_id" text NOT NULL,
	"strategy_type" "strategy_type" NOT NULL,
	"mode" "execution_mode" NOT NULL,
	"status" "trade_status" DEFAULT 'open' NOT NULL,
	"outcome" text NOT NULL,
	"token_id" text,
	"quantity" numeric(24, 8) DEFAULT 0 NOT NULL,
	"open_quantity" numeric(24, 8) DEFAULT 0 NOT NULL,
	"average_entry_price" numeric(12, 8) DEFAULT 0 NOT NULL,
	"average_exit_price" numeric(12, 8),
	"entry_notional" numeric(24, 8) DEFAULT 0 NOT NULL,
	"exit_notional" numeric(24, 8) DEFAULT 0 NOT NULL,
	"gross_realized_pnl" numeric(24, 8) DEFAULT 0 NOT NULL,
	"fees" numeric(24, 8) DEFAULT 0 NOT NULL,
	"net_realized_pnl" numeric(24, 8) DEFAULT 0 NOT NULL,
	"unrealized_pnl" numeric(24, 8) DEFAULT 0 NOT NULL,
	"highest_price" numeric(12, 8),
	"entry_confidence" numeric(12, 8) NOT NULL,
	"close_reason" text,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "analyses" ADD CONSTRAINT "analyses_condition_id_markets_condition_id_fk" FOREIGN KEY ("condition_id") REFERENCES "public"."markets"("condition_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fills" ADD CONSTRAINT "fills_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fills" ADD CONSTRAINT "fills_trade_id_trades_id_fk" FOREIGN KEY ("trade_id") REFERENCES "public"."trades"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_snapshots" ADD CONSTRAINT "market_snapshots_condition_id_markets_condition_id_fk" FOREIGN KEY ("condition_id") REFERENCES "public"."markets"("condition_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "news_items" ADD CONSTRAINT "news_items_condition_id_markets_condition_id_fk" FOREIGN KEY ("condition_id") REFERENCES "public"."markets"("condition_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunities" ADD CONSTRAINT "opportunities_analysis_id_analyses_id_fk" FOREIGN KEY ("analysis_id") REFERENCES "public"."analyses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opportunities" ADD CONSTRAINT "opportunities_condition_id_markets_condition_id_fk" FOREIGN KEY ("condition_id") REFERENCES "public"."markets"("condition_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_trade_id_trades_id_fk" FOREIGN KEY ("trade_id") REFERENCES "public"."trades"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_condition_id_markets_condition_id_fk" FOREIGN KEY ("condition_id") REFERENCES "public"."markets"("condition_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trades" ADD CONSTRAINT "trades_opportunity_id_opportunities_id_fk" FOREIGN KEY ("opportunity_id") REFERENCES "public"."opportunities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trades" ADD CONSTRAINT "trades_analysis_id_analyses_id_fk" FOREIGN KEY ("analysis_id") REFERENCES "public"."analyses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trades" ADD CONSTRAINT "trades_condition_id_markets_condition_id_fk" FOREIGN KEY ("condition_id") REFERENCES "public"."markets"("condition_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_logs_time_idx" ON "activity_logs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "activity_logs_type_idx" ON "activity_logs" USING btree ("event_type");--> statement-breakpoint
CREATE INDEX "analyses_market_time_idx" ON "analyses" USING btree ("condition_id","created_at");--> statement-breakpoint
CREATE INDEX "analyses_confidence_idx" ON "analyses" USING btree ("confidence");--> statement-breakpoint
CREATE UNIQUE INDEX "configurations_active_idx" ON "configurations" USING btree ("is_active") WHERE "configurations"."is_active" = true;--> statement-breakpoint
CREATE INDEX "equity_snapshots_mode_time_idx" ON "equity_snapshots" USING btree ("mode","captured_at");--> statement-breakpoint
CREATE UNIQUE INDEX "fills_external_id_idx" ON "fills" USING btree ("external_fill_id");--> statement-breakpoint
CREATE INDEX "fills_trade_time_idx" ON "fills" USING btree ("trade_id","filled_at");--> statement-breakpoint
CREATE INDEX "market_snapshots_market_time_idx" ON "market_snapshots" USING btree ("condition_id","captured_at");--> statement-breakpoint
CREATE INDEX "markets_active_liquidity_idx" ON "markets" USING btree ("active","liquidity");--> statement-breakpoint
CREATE INDEX "markets_event_idx" ON "markets" USING btree ("event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "markets_slug_idx" ON "markets" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "news_items_url_idx" ON "news_items" USING btree ("url");--> statement-breakpoint
CREATE INDEX "news_items_market_time_idx" ON "news_items" USING btree ("condition_id","published_at");--> statement-breakpoint
CREATE INDEX "opportunities_status_time_idx" ON "opportunities" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "opportunities_market_idx" ON "opportunities" USING btree ("condition_id");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_client_id_idx" ON "orders" USING btree ("client_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_external_id_idx" ON "orders" USING btree ("external_order_id");--> statement-breakpoint
CREATE INDEX "orders_trade_idx" ON "orders" USING btree ("trade_id");--> statement-breakpoint
CREATE INDEX "orders_status_idx" ON "orders" USING btree ("status");--> statement-breakpoint
CREATE INDEX "trades_status_time_idx" ON "trades" USING btree ("status","opened_at");--> statement-breakpoint
CREATE INDEX "trades_market_idx" ON "trades" USING btree ("condition_id");--> statement-breakpoint
CREATE INDEX "trades_closed_time_idx" ON "trades" USING btree ("closed_at");