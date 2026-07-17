import { sql } from "drizzle-orm";

import { db, sqlClient } from "@/db/client";
import { getRuntimeEnv } from "@/lib/env";

interface CheckResult {
  name: string;
  ok: boolean;
  latencyMs: number;
  detail: string;
}

async function check(name: string, operation: () => Promise<string>): Promise<CheckResult> {
  const startedAt = Date.now();
  try {
    const detail = await operation();
    return { name, ok: true, latencyMs: Date.now() - startedAt, detail };
  } catch (error) {
    return {
      name,
      ok: false,
      latencyMs: Date.now() - startedAt,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

async function main() {
  const results: CheckResult[] = [];
  results.push(
    await check("PostgreSQL", async () => {
      await db.execute(sql`select 1 as ok`);
      const [profile, state] = await Promise.all([
        db.query.configurations.findFirst(),
        db.query.engineState.findFirst(),
      ]);
      if (!profile || !state) throw new Error("Schema is reachable but seed records are missing.");
      return `schema ready; active profile: ${profile.name}`;
    }),
  );
  results.push(
    await check("Polymarket CLOB", async () => {
      const response = await fetch("https://clob.polymarket.com/time", {
        signal: AbortSignal.timeout(10_000),
        cache: "no-store",
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const serverTime = await response.text();
      return `public API ready; server time received (${serverTime.length} bytes)`;
    }),
  );
  results.push(
    await check("Z.AI GLM-5.2", async () => {
      const env = getRuntimeEnv();
      const response = await fetch(new URL("chat/completions", env.zaiBaseUrl).toString(), {
        method: "POST",
        headers: { Authorization: `Bearer ${env.zaiApiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "glm-5.2",
          messages: [{ role: "user", content: "Reply with exactly OK" }],
          thinking: { type: "disabled" },
          max_tokens: 8,
        }),
        signal: AbortSignal.timeout(45_000),
      });
      const body = (await response.json().catch(() => ({}))) as {
        choices?: Array<{ message?: { content?: string } }>;
        error?: { message?: string };
      };
      if (!response.ok) throw new Error(body.error?.message ?? `HTTP ${response.status}`);
      if (!body.choices?.[0]?.message?.content) throw new Error("The model returned no content.");
      return "authenticated model response received";
    }),
  );

  console.table(results);
  await sqlClient.end();
  if (results.some((result) => !result.ok)) process.exitCode = 1;
}

main().catch(async (error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  await sqlClient.end();
  process.exitCode = 1;
});