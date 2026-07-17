import { NextResponse } from "next/server";
import { z } from "zod";

import { engineState } from "@/db/schema";
import { db } from "@/db/client";
import { SafeLiveBroker } from "@/engine/safe-live-broker";
import { PaperBroker } from "@/engine/paper-broker";
import { runTradingCycle } from "@/engine/cycle";
import { ensureEngineState, getActiveConfig, recordActivity, updateEngineState } from "@/engine/state";
import { getCapabilityStatus } from "@/lib/env";
import { checkGeoblock } from "@/services/polymarket";
import { eq } from "drizzle-orm";

const requestSchema = z.object({
  action: z.enum(["start", "pause", "stop", "kill", "reset_kill", "run_once"]),
});

export async function POST(request: Request) {
  try {
    const { action } = requestSchema.parse(await request.json());
    const config = await getActiveConfig();
    await ensureEngineState(config);

    if (action === "start" || action === "run_once") {
      if (config.execution.mode === "live") {
        if (!getCapabilityStatus().liveTrading) {
          return NextResponse.json({ error: "Live wallet and CLOB credentials are incomplete." }, { status: 409 });
        }
        const geo = await checkGeoblock();
        await updateEngineState({
          geoblockAllowed: geo.allowed,
          geoblockCountry: geo.country,
          geoblockCheckedAt: new Date(),
        });
        if (!geo.allowed) return NextResponse.json({ error: `Live trading is unavailable from ${geo.country ?? "this region"}.` }, { status: 451 });
      }
    }

    if (action === "start") {
      await updateEngineState({ desiredStatus: "running", killSwitch: false, lastError: null });
    } else if (action === "pause") {
      await updateEngineState({ desiredStatus: "paused" });
    } else if (action === "stop") {
      await updateEngineState({ desiredStatus: "stopped" });
    } else if (action === "kill") {
      await updateEngineState({ desiredStatus: "stopped", killSwitch: true, status: "stopped" });
    } else if (action === "reset_kill") {
      await updateEngineState({ killSwitch: false, lastError: null });
    } else if (action === "run_once") {
      const state = await db.query.engineState.findFirst({ where: eq(engineState.id, "primary") });
      const heartbeatIsFresh = state?.lastHeartbeatAt && Date.now() - state.lastHeartbeatAt.getTime() < 30_000;
      if (state?.status === "running" && heartbeatIsFresh) {
        return NextResponse.json({ error: "A worker cycle is already running." }, { status: 409 });
      }
      const broker = config.execution.mode === "live" ? new SafeLiveBroker() : new PaperBroker();
      await runTradingCycle(broker);
      await updateEngineState({ status: "stopped", stoppedAt: new Date(), processId: null });
    }

    if (
      ["pause", "stop", "kill"].includes(action) &&
      config.execution.mode === "live" &&
      config.safety.cancelOrdersOnShutdown &&
      getCapabilityStatus().liveTrading
    ) {
      await new SafeLiveBroker().cancelAll();
    }

    await recordActivity("engine.command", `Engine command received: ${action}.`, { context: { action } });
    const state = await db.query.engineState.findFirst({ where: eq(engineState.id, "primary") });
    return NextResponse.json({ ok: true, state });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Engine command failed." }, { status: 400 });
  }
}