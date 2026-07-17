import { eq } from "drizzle-orm";

import { db, sqlClient } from "@/db/client";
import { engineState } from "@/db/schema";
import { SafeLiveBroker } from "@/engine/safe-live-broker";
import { PaperBroker } from "@/engine/paper-broker";
import { runTradingCycle } from "@/engine/cycle";
import { raiseAlert, resolveAlert } from "@/engine/alerts";
import { ensureEngineState, getActiveConfig, recordActivity, updateEngineState } from "@/engine/state";
import type { Broker } from "@/engine/broker";
import { logger } from "@/lib/logger";

const once = process.argv.includes("--once");
let shuttingDown = false;
let broker: Broker | undefined;

const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function scheduleIsActive(config: Awaited<ReturnType<typeof getActiveConfig>>, now = new Date()) {
  if (!config.scheduler.runOnWeekends && (now.getUTCDay() === 0 || now.getUTCDay() === 6)) return false;
  const start = config.scheduler.activeHoursStartUtc;
  const end = config.scheduler.activeHoursEndUtc;
  if (start === end) return true;
  return start < end
    ? now.getUTCHours() >= start && now.getUTCHours() <= end
    : now.getUTCHours() >= start || now.getUTCHours() <= end;
}

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "Worker is shutting down");
  const config = await getActiveConfig().catch(() => undefined);
  if (broker && config?.safety.cancelOrdersOnShutdown) await broker.cancelAll().catch(() => undefined);
  await updateEngineState({ status: "stopped", desiredStatus: "stopped", stoppedAt: new Date(), processId: null }).catch(() => undefined);
  await recordActivity("engine.stopped", `Worker stopped after ${signal}.`).catch(() => undefined);
  await sqlClient.end().catch(() => undefined);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

async function main() {
  let config = await getActiveConfig();
  await ensureEngineState(config);
  broker = config.execution.mode === "live" ? new SafeLiveBroker() : new PaperBroker();
  await updateEngineState({ status: "starting", processId: process.pid, startedAt: new Date(), stoppedAt: null });
  await recordActivity("engine.started", "Autonomous worker process started.", { context: { processId: process.pid } });

  if (once) {
    await runTradingCycle(broker);
    await updateEngineState({ status: "stopped", stoppedAt: new Date(), processId: null });
    return;
  }

  let lastCycleAt = 0;
  let lastHeartbeatAt = 0;
  let failureStreak = 0;
  while (!shuttingDown) {
    const state = await db.query.engineState.findFirst({ where: eq(engineState.id, "primary") });
    config = await getActiveConfig();
    const expectedBrokerMode = config.execution.mode;
    if ((expectedBrokerMode === "live" && !(broker instanceof SafeLiveBroker)) || (expectedBrokerMode === "paper" && !(broker instanceof PaperBroker))) {
      await broker.cancelAll();
      broker = expectedBrokerMode === "live" ? new SafeLiveBroker() : new PaperBroker();
    }

    if (state?.desiredStatus === "running" && scheduleIsActive(config)) {
      const now = Date.now();
      if (now - lastHeartbeatAt >= config.safety.heartbeatSeconds * 1_000) {
        await broker.heartbeat();
        await updateEngineState({ lastHeartbeatAt: new Date(), status: "running", processId: process.pid });
        lastHeartbeatAt = now;
      }
      if (now - lastCycleAt >= config.scheduler.scanIntervalSeconds * 1_000) {
        try {
          await runTradingCycle(broker);
          if (failureStreak > 0) {
            failureStreak = 0;
            await updateEngineState({ cycleFailureStreak: 0 });
            await resolveAlert("cycle.failures");
          }
          const fresh = await db.query.engineState.findFirst({ where: eq(engineState.id, "primary") });
          if (config.execution.mode === "live" && fresh?.liveCash !== null && fresh?.liveCash !== undefined && fresh.liveCash < config.alerts.lowCollateralThreshold) {
            await raiseAlert(config, {
              type: "collateral.low",
              severity: "warning",
              title: "Low collateral",
              message: `Live collateral is ${fresh.liveCash.toFixed(2)}, below the ${config.alerts.lowCollateralThreshold} threshold.`,
              dedupKey: "collateral.low",
              context: { liveCash: fresh.liveCash },
            });
          } else if (config.execution.mode === "live") {
            await resolveAlert("collateral.low");
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : "Unknown engine error.";
          failureStreak += 1;
          logger.error({ error: message }, "Trading cycle failed");
          await updateEngineState({ status: "error", lastError: message, lastHeartbeatAt: new Date(), cycleFailureStreak: failureStreak });
          await recordActivity("cycle.failed", message, { level: "error" });
          if (failureStreak >= config.alerts.maxCycleFailures) {
            await raiseAlert(config, {
              type: "cycle.failures",
              severity: "critical",
              title: "Repeated trading-cycle failures",
              message,
              dedupKey: "cycle.failures",
              context: { failureStreak },
            });
          }
        }
        lastCycleAt = Date.now();
      }
    } else {
      const status = state?.desiredStatus === "paused" || state?.desiredStatus === "running" ? "paused" : "stopped";
      await updateEngineState({ status, lastHeartbeatAt: new Date(), processId: process.pid });
    }
    await wait(1_000);
  }
}

main()
  .catch(async (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    logger.fatal({ error: message }, "Worker terminated unexpectedly");
    await updateEngineState({ status: "error", lastError: message }).catch(() => undefined);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (once) await sqlClient.end().catch(() => undefined);
  });