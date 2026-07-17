import { eq } from "drizzle-orm";

import { db } from "@/db/client";
import { engineState } from "@/db/schema";
import type { StrategyConfig } from "@/domain/config";

export type CircuitState = "closed" | "open" | "half_open";

export interface CircuitStatus {
  state: CircuitState;
  allowCall: boolean;
  failureStreak: number;
  openedAt?: Date;
}

/**
 * Reads the persisted AI circuit-breaker state. When the breaker is open but its
 * cooldown has elapsed, it reports `half_open` and allows a single trial call.
 */
export async function getAiCircuit(config: StrategyConfig): Promise<CircuitStatus> {
  const row = await db.query.engineState.findFirst({ where: eq(engineState.id, "primary") });
  const state = (row?.aiCircuitState ?? "closed") as CircuitState;
  const failureStreak = row?.aiFailureStreak ?? 0;
  const openedAt = row?.aiCircuitOpenedAt ?? undefined;

  if (state === "open") {
    const cooldownMs = config.analysis.circuitCooldownMinutes * 60_000;
    const elapsed = openedAt ? Date.now() - openedAt.getTime() : Number.POSITIVE_INFINITY;
    if (elapsed >= cooldownMs) {
      await db
        .update(engineState)
        .set({ aiCircuitState: "half_open", updatedAt: new Date() })
        .where(eq(engineState.id, "primary"));
      return { state: "half_open", allowCall: true, failureStreak, openedAt };
    }
    return { state: "open", allowCall: false, failureStreak, openedAt };
  }
  return { state, allowCall: true, failureStreak, openedAt };
}

export async function recordAiSuccess(): Promise<void> {
  await db
    .update(engineState)
    .set({ aiCircuitState: "closed", aiFailureStreak: 0, aiCircuitOpenedAt: null, degradedMode: false, updatedAt: new Date() })
    .where(eq(engineState.id, "primary"));
}

/**
 * Records a provider failure and trips the breaker once the configured
 * consecutive-failure threshold is reached. Returns whether the breaker is now open.
 */
export async function recordAiFailure(config: StrategyConfig): Promise<boolean> {
  const row = await db.query.engineState.findFirst({ where: eq(engineState.id, "primary") });
  const nextStreak = (row?.aiFailureStreak ?? 0) + 1;
  const shouldOpen = nextStreak >= config.analysis.circuitBreakerThreshold;
  await db
    .update(engineState)
    .set({
      aiFailureStreak: nextStreak,
      aiCircuitState: shouldOpen ? "open" : row?.aiCircuitState === "half_open" ? "open" : "closed",
      aiCircuitOpenedAt: shouldOpen || row?.aiCircuitState === "half_open" ? new Date() : row?.aiCircuitOpenedAt ?? null,
      degradedMode: shouldOpen,
      updatedAt: new Date(),
    })
    .where(eq(engineState.id, "primary"));
  return shouldOpen;
}
