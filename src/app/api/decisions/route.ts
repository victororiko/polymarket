import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";

import { db } from "@/db/client";
import { decisionEnvelopes } from "@/db/schema";

/**
 * Read-only audit endpoint returning the immutable decision envelope(s) that make
 * a trade reproducible. Query by `id` for one, or `opportunityId`/`conditionId`.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  const opportunityId = url.searchParams.get("opportunityId");
  const conditionId = url.searchParams.get("conditionId");

  if (id) {
    const row = await db.query.decisionEnvelopes.findFirst({ where: eq(decisionEnvelopes.id, id) });
    return row ? NextResponse.json(row) : NextResponse.json({ error: "Envelope not found." }, { status: 404 });
  }
  if (opportunityId) {
    const rows = await db.query.decisionEnvelopes.findMany({
      where: eq(decisionEnvelopes.opportunityId, opportunityId),
      orderBy: [desc(decisionEnvelopes.createdAt)],
    });
    return NextResponse.json(rows);
  }
  if (conditionId) {
    const rows = await db.query.decisionEnvelopes.findMany({
      where: eq(decisionEnvelopes.conditionId, conditionId),
      orderBy: [desc(decisionEnvelopes.createdAt)],
      limit: 20,
    });
    return NextResponse.json(rows);
  }
  const rows = await db.query.decisionEnvelopes.findMany({ orderBy: [desc(decisionEnvelopes.createdAt)], limit: 20 });
  return NextResponse.json(rows);
}
