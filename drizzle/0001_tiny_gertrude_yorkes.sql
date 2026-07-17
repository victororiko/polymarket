ALTER TYPE "public"."trade_status" ADD VALUE 'pending' BEFORE 'open';--> statement-breakpoint
ALTER TABLE "engine_state" ADD COLUMN "cycle_lease_id" text;--> statement-breakpoint
ALTER TABLE "engine_state" ADD COLUMN "cycle_lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "engine_state" ADD COLUMN "geoblock_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "engine_state" ADD COLUMN "live_cash" numeric(24, 8);--> statement-breakpoint
ALTER TABLE "engine_state" ADD COLUMN "last_live_balance_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "reserved_notional" numeric(24, 8) DEFAULT 0 NOT NULL;