import { NextResponse } from "next/server";
import { z } from "zod";

import { approveOpportunity, listPendingApprovals, rejectOpportunity } from "@/engine/approvals";

const actionSchema = z.object({
  id: z.string().min(1),
  action: z.enum(["approve", "reject"]),
  note: z.string().max(500).optional(),
  approver: z.string().max(120).optional(),
});

export async function GET() {
  const rows = await listPendingApprovals();
  return NextResponse.json(
    rows.map(({ opportunity, market }) => ({
      id: opportunity.id,
      market: market.question,
      category: market.category ?? "Other",
      strategy: opportunity.strategyType,
      outcome: opportunity.outcome,
      confidence: opportunity.confidence,
      edge: opportunity.expectedEdge,
      annualizedEdge: opportunity.annualizedEdge,
      amount: opportunity.suggestedAmount,
      horizonBucket: opportunity.horizonBucket,
      resolvesAt: opportunity.resolvesAt?.toISOString() ?? null,
      createdAt: opportunity.createdAt.toISOString(),
    })),
  );
}

export async function POST(request: Request) {
  try {
    const payload = actionSchema.parse(await request.json());
    const ok = payload.action === "approve"
      ? await approveOpportunity(payload.id, payload.approver ?? "operator", payload.note)
      : await rejectOpportunity(payload.id, payload.note);
    if (!ok) return NextResponse.json({ error: "The opportunity is no longer pending approval." }, { status: 409 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Approval action failed." }, { status: 400 });
  }
}
