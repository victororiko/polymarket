import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { db } from "@/db/client";
import { getActiveConfig } from "@/engine/state";
import { getRuntimeEnv } from "@/lib/env";

const requestSchema = z.object({ target: z.enum(["database", "ai", "polymarket"]) });

export async function POST(request: Request) {
  const startedAt = Date.now();
  try {
    const { target } = requestSchema.parse(await request.json());
    if (target === "database") {
      await db.execute(sql`select 1 as ok`);
    } else if (target === "polymarket") {
      const response = await fetch("https://clob.polymarket.com/time", { signal: AbortSignal.timeout(10_000), cache: "no-store" });
      if (!response.ok) throw new Error(`CLOB returned HTTP ${response.status}.`);
    } else {
      const [env, config] = await Promise.all([Promise.resolve(getRuntimeEnv()), getActiveConfig()]);
      const response = await fetch(new URL("chat/completions", env.zaiBaseUrl).toString(), {
        method: "POST",
        headers: { Authorization: `Bearer ${env.zaiApiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: config.analysis.model,
          messages: [{ role: "user", content: "Reply with exactly: OK" }],
          max_tokens: 8,
          thinking: { type: "disabled" },
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(body.error?.message ?? `Z.AI returned HTTP ${response.status}.`);
      }
    }
    return NextResponse.json({ ok: true, target, latencyMs: Date.now() - startedAt });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Connection test failed.", latencyMs: Date.now() - startedAt },
      { status: 502 },
    );
  }
}