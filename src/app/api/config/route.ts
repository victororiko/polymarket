import { and, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { db } from "@/db/client";
import { configurations, configVersions, trades } from "@/db/schema";
import { strategyConfigSchema } from "@/domain/config";
import { configHash } from "@/engine/decision-envelope";
import { getCapabilityStatus } from "@/lib/env";

const updateSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().positive(),
  name: z.string().min(2).max(100),
  settings: strategyConfigSchema,
});
const createSchema = z.object({ name: z.string().min(2).max(100), sourceId: z.string().min(1) });
const activateSchema = z.object({ id: z.string().min(1) });

async function modeChangeBlocked(nextMode: "paper" | "live") {
  const active = await db.query.configurations.findFirst({ where: eq(configurations.isActive, true) });
  if (!active) return false;
  const current = strategyConfigSchema.parse(active.settings);
  if (current.execution.mode === nextMode) return false;
  const position = await db.query.trades.findFirst({
    where: inArray(trades.status, ["pending", "open", "closing"]),
  });
  return Boolean(position);
}

export async function GET() {
  return NextResponse.json(await db.query.configurations.findMany({ orderBy: [configurations.name] }));
}

export async function PUT(request: Request) {
  try {
    const payload = updateSchema.parse(await request.json());
    if (payload.settings.execution.mode === "live" && !getCapabilityStatus().liveTrading) {
      return NextResponse.json({ error: "Live trading cannot be selected until all wallet and CLOB credentials are configured." }, { status: 409 });
    }
    if (await modeChangeBlocked(payload.settings.execution.mode)) {
      return NextResponse.json({ error: "Trading mode cannot change while any position or order is pending, open, or closing." }, { status: 409 });
    }
    const [updated] = await db
      .update(configurations)
      .set({ name: payload.name, settings: payload.settings, version: payload.version + 1, updatedAt: new Date() })
      .where(and(eq(configurations.id, payload.id), eq(configurations.version, payload.version)))
      .returning();
    if (!updated) return NextResponse.json({ error: "This profile changed elsewhere. Refresh before saving again." }, { status: 409 });
    await db.insert(configVersions).values({
      configId: updated.id,
      version: updated.version,
      name: updated.name,
      settings: payload.settings,
      configHash: configHash(payload.settings),
      changedBy: "operator",
    }).onConflictDoNothing();
    return NextResponse.json(updated);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Configuration is invalid." }, { status: 400 });
  }
}

export async function POST(request: Request) {
  try {
    const payload = createSchema.parse(await request.json());
    const source = await db.query.configurations.findFirst({ where: eq(configurations.id, payload.sourceId) });
    if (!source) return NextResponse.json({ error: "Source profile was not found." }, { status: 404 });
    const [created] = await db
      .insert(configurations)
      .values({ id: crypto.randomUUID(), name: payload.name, settings: source.settings, isActive: false })
      .returning();
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Profile creation failed." }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  try {
    const { id } = activateSchema.parse(await request.json());
    const target = await db.query.configurations.findFirst({ where: eq(configurations.id, id) });
    if (!target) return NextResponse.json({ error: "Profile was not found." }, { status: 404 });
    const targetConfig = strategyConfigSchema.parse(target.settings);
    if (targetConfig.execution.mode === "live" && !getCapabilityStatus().liveTrading) {
      return NextResponse.json({ error: "Live profile activation requires complete wallet and CLOB credentials." }, { status: 409 });
    }
    if (await modeChangeBlocked(targetConfig.execution.mode)) {
      return NextResponse.json({ error: "Trading mode cannot change while any position or order is pending, open, or closing." }, { status: 409 });
    }
    await db.transaction(async (transaction) => {
      await transaction.update(configurations).set({ isActive: false });
      const [activated] = await transaction
        .update(configurations)
        .set({ isActive: true, updatedAt: new Date() })
        .where(eq(configurations.id, id))
        .returning({ id: configurations.id });
      if (!activated) throw new Error("Profile was not found.");
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Profile activation failed." }, { status: 400 });
  }
}