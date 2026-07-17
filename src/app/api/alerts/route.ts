import { NextResponse } from "next/server";
import { z } from "zod";

import { acknowledgeAlert, listRecentAlerts, resolveAlert } from "@/engine/alerts";

const actionSchema = z.object({
  id: z.string().min(1).optional(),
  dedupKey: z.string().min(1).optional(),
  action: z.enum(["acknowledge", "resolve"]),
});

export async function GET() {
  const rows = await listRecentAlerts();
  return NextResponse.json(
    rows.map((row) => ({
      id: row.id,
      severity: row.severity,
      type: row.type,
      title: row.title,
      message: row.message,
      status: row.status,
      context: row.context,
      createdAt: row.createdAt.toISOString(),
      acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
      resolvedAt: row.resolvedAt?.toISOString() ?? null,
    })),
  );
}

export async function POST(request: Request) {
  try {
    const payload = actionSchema.parse(await request.json());
    if (payload.action === "acknowledge") {
      if (!payload.id) return NextResponse.json({ error: "An alert id is required to acknowledge." }, { status: 400 });
      await acknowledgeAlert(payload.id);
    } else {
      if (!payload.dedupKey) return NextResponse.json({ error: "A dedupKey is required to resolve." }, { status: 400 });
      await resolveAlert(payload.dedupKey);
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Alert action failed." }, { status: 400 });
  }
}
