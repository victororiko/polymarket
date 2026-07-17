CREATE TYPE "public"."alert_severity" AS ENUM('info', 'warning', 'critical');--> statement-breakpoint
CREATE TYPE "public"."alert_status" AS ENUM('open', 'acknowledged', 'resolved');--> statement-breakpoint
CREATE TYPE "public"."evidence_stance" AS ENUM('supports', 'refutes', 'neutral', 'unrelated');--> statement-breakpoint
CREATE TYPE "public"."settlement_status" AS ENUM('trading', 'closed', 'proposed', 'disputed', 'finalized', 'redeemable', 'redeemed');--> statement-breakpoint
CREATE TYPE "public"."source_class" AS ENUM('primary', 'official', 'reputable', 'secondary', 'social', 'aggregator', 'unknown');--> statement-breakpoint
ALTER TYPE "public"."opportunity_status" ADD VALUE 'pending_approval' BEFORE 'approved';--> statement-breakpoint
CREATE TABLE "alert_channels" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"type" text DEFAULT 'webhook' NOT NULL,
	"target" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"min_severity" "alert_severity" DEFAULT 'warning' NOT NULL,
	"events" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_delivery_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "alert_events" (
	"id" text PRIMARY KEY NOT NULL,
	"dedup_key" text NOT NULL,
	"severity" "alert_severity" DEFAULT 'warning' NOT NULL,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"context" jsonb,
	"status" "alert_status" DEFAULT 'open' NOT NULL,
	"acknowledged_at" timestamp with time zone,
	"acknowledged_by" text,
	"resolved_at" timestamp with time zone,
	"delivered_channels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"delivery_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analysis_evidence" (
	"id" text PRIMARY KEY NOT NULL,
	"analysis_id" text NOT NULL,
	"condition_id" text NOT NULL,
	"url" text NOT NULL,
	"title" text,
	"source" text,
	"source_class" "source_class" DEFAULT 'unknown' NOT NULL,
	"stance" "evidence_stance" DEFAULT 'neutral' NOT NULL,
	"cited" boolean DEFAULT false NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"content_hash" text,
	"snapshot" text,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "config_versions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "config_versions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"config_id" text NOT NULL,
	"version" integer NOT NULL,
	"name" text NOT NULL,
	"settings" jsonb NOT NULL,
	"config_hash" text NOT NULL,
	"changed_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cycle_reports" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cycle_reports_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"cycle" bigint DEFAULT 0 NOT NULL,
	"mode" "execution_mode" NOT NULL,
	"discovered" integer DEFAULT 0 NOT NULL,
	"horizon_excluded" integer DEFAULT 0 NOT NULL,
	"liquidity_excluded" integer DEFAULT 0 NOT NULL,
	"category_excluded" integer DEFAULT 0 NOT NULL,
	"watchlist_excluded" integer DEFAULT 0 NOT NULL,
	"quote_failed" integer DEFAULT 0 NOT NULL,
	"analyzed" integer DEFAULT 0 NOT NULL,
	"analysis_reused" integer DEFAULT 0 NOT NULL,
	"analysis_failed" integer DEFAULT 0 NOT NULL,
	"opportunities" integer DEFAULT 0 NOT NULL,
	"approved" integer DEFAULT 0 NOT NULL,
	"pending_approval" integer DEFAULT 0 NOT NULL,
	"rejected" integer DEFAULT 0 NOT NULL,
	"executed" integer DEFAULT 0 NOT NULL,
	"degraded" boolean DEFAULT false NOT NULL,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "decision_envelopes" (
	"id" text PRIMARY KEY NOT NULL,
	"opportunity_id" text,
	"condition_id" text NOT NULL,
	"analysis_id" text,
	"strategy_type" "strategy_type" NOT NULL,
	"mode" "execution_mode" NOT NULL,
	"config_id" text,
	"config_version" integer,
	"config_hash" text,
	"build_id" text,
	"model" text,
	"model_params" jsonb,
	"prompt_hash" text,
	"input_hash" text,
	"evidence_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"book_snapshot" jsonb,
	"risk_context" jsonb,
	"risk_result" jsonb,
	"approval" jsonb,
	"signed_order_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "watchlist" (
	"id" text PRIMARY KEY NOT NULL,
	"condition_id" text NOT NULL,
	"kind" text DEFAULT 'pin' NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "analyses" ADD COLUMN "input_hash" text;--> statement-breakpoint
ALTER TABLE "analyses" ADD COLUMN "provider" text;--> statement-breakpoint
ALTER TABLE "analyses" ADD COLUMN "attempts" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "analyses" ADD COLUMN "degraded" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "analyses" ADD COLUMN "evidence_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "engine_state" ADD COLUMN "live_token_value" numeric(24, 8);--> statement-breakpoint
ALTER TABLE "engine_state" ADD COLUMN "pending_settlement_value" numeric(24, 8) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "engine_state" ADD COLUMN "reconciliation_ok" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "engine_state" ADD COLUMN "reconciliation_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "engine_state" ADD COLUMN "reconciliation_drift" jsonb;--> statement-breakpoint
ALTER TABLE "engine_state" ADD COLUMN "degraded_mode" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "engine_state" ADD COLUMN "ai_circuit_state" text DEFAULT 'closed' NOT NULL;--> statement-breakpoint
ALTER TABLE "engine_state" ADD COLUMN "ai_circuit_opened_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "engine_state" ADD COLUMN "ai_failure_streak" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "engine_state" ADD COLUMN "cycle_failure_streak" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "close_time" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "resolution_rules" text;--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "resolution_rules_hash" text;--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "resolution_contract_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "contract_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "factors" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "settlement_status" "settlement_status" DEFAULT 'trading' NOT NULL;--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "resolved_outcome" text;--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "resolved_probability" numeric(12, 8);--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "resolved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "finalized_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "first_seen_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "markets" ADD COLUMN "tombstoned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "news_items" ADD COLUMN "source_class" "source_class" DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "news_items" ADD COLUMN "content_hash" text;--> statement-breakpoint
ALTER TABLE "news_items" ADD COLUMN "snapshot" text;--> statement-breakpoint
ALTER TABLE "news_items" ADD COLUMN "fetched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "opportunities" ADD COLUMN "fair_probability" numeric(12, 8);--> statement-breakpoint
ALTER TABLE "opportunities" ADD COLUMN "market_probability" numeric(12, 8);--> statement-breakpoint
ALTER TABLE "opportunities" ADD COLUMN "horizon_bucket" text;--> statement-breakpoint
ALTER TABLE "opportunities" ADD COLUMN "resolves_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "opportunities" ADD COLUMN "capital_duration_days" numeric(24, 8);--> statement-breakpoint
ALTER TABLE "opportunities" ADD COLUMN "annualized_edge" numeric(12, 8);--> statement-breakpoint
ALTER TABLE "opportunities" ADD COLUMN "execution_mode" text DEFAULT 'autonomous' NOT NULL;--> statement-breakpoint
ALTER TABLE "opportunities" ADD COLUMN "approved_by" text;--> statement-breakpoint
ALTER TABLE "opportunities" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "opportunities" ADD COLUMN "approval_note" text;--> statement-breakpoint
ALTER TABLE "opportunities" ADD COLUMN "decision_envelope_id" text;--> statement-breakpoint
ALTER TABLE "opportunities" ADD COLUMN "risk_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "settlement_status" "settlement_status" DEFAULT 'trading' NOT NULL;--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "resolved_outcome" text;--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "settlement_pnl" numeric(24, 8) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "redeemed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "resolves_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "capital_duration_days" numeric(24, 8);--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "stop_loss_price" numeric(12, 8);--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "target_price" numeric(12, 8);--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "current_bid" numeric(12, 8);--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "marked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "decision_envelope_id" text;--> statement-breakpoint
ALTER TABLE "analysis_evidence" ADD CONSTRAINT "analysis_evidence_analysis_id_analyses_id_fk" FOREIGN KEY ("analysis_id") REFERENCES "public"."analyses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "alert_events_status_time_idx" ON "alert_events" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "alert_events_open_dedup_idx" ON "alert_events" USING btree ("dedup_key") WHERE "alert_events"."status" = 'open';--> statement-breakpoint
CREATE INDEX "analysis_evidence_analysis_idx" ON "analysis_evidence" USING btree ("analysis_id");--> statement-breakpoint
CREATE INDEX "analysis_evidence_market_idx" ON "analysis_evidence" USING btree ("condition_id");--> statement-breakpoint
CREATE UNIQUE INDEX "config_versions_id_version_idx" ON "config_versions" USING btree ("config_id","version");--> statement-breakpoint
CREATE INDEX "cycle_reports_time_idx" ON "cycle_reports" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "decision_envelopes_market_idx" ON "decision_envelopes" USING btree ("condition_id");--> statement-breakpoint
CREATE INDEX "decision_envelopes_opportunity_idx" ON "decision_envelopes" USING btree ("opportunity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "watchlist_condition_kind_idx" ON "watchlist" USING btree ("condition_id","kind");--> statement-breakpoint
CREATE INDEX "analyses_input_hash_idx" ON "analyses" USING btree ("condition_id","input_hash");--> statement-breakpoint
CREATE INDEX "markets_settlement_idx" ON "markets" USING btree ("settlement_status");--> statement-breakpoint
CREATE INDEX "markets_end_date_idx" ON "markets" USING btree ("end_date");