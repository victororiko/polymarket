import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { db } from "@/db/client";
import { watchlist } from "@/db/schema";

const upsertSchema = z.object({
  conditionId: z.string().min(1),
  kind: z.enum(["pin", "exclude"]).default("pin"),
  note: z.string().max(300).optional(),
});
const deleteSchema = z.object({ conditionId: z.string().min(1), kind: z.enum(["pin", "exclude"]) });

export async function GET() {
  const rows = await db.query.watchlist.findMany({ orderBy: [desc(watchlist.createdAt)] });
  return NextResponse.json(rows);
}

export async function POST(request: Request) {
  try {
    const payload = upsertSchema.parse(await request.json());
    await db
      .insert(watchlist)
      .values({ id: crypto.randomUUID(), conditionId: payload.conditionId, kind: payload.kind, note: payload.note })
      .onConflictDoNothing();
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Watchlist update failed." }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  try {
    const payload = deleteSchema.parse(await request.json());
    await db
      .delete(watchlist)
      .where(and(eq(watchlist.conditionId, payload.conditionId), eq(watchlist.kind, payload.kind)));
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Watchlist delete failed." }, { status: 400 });
  }
}
