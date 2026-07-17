import { and, desc, eq, lt } from "drizzle-orm";

import { db } from "@/db/client";
import { markets, opportunities } from "@/db/schema";
import type { StrategyConfig } from "@/domain/config";

export async function listPendingApprovals() {
  return db
    .select({ opportunity: opportunities, market: markets })
    .from(opportunities)
    .innerJoin(markets, eq(opportunities.conditionId, markets.conditionId))
    .where(eq(opportunities.status, "pending_approval"))
    .orderBy(desc(opportunities.createdAt))
    .limit(50);
}

/**
 * Approves a pending opportunity. Approval only records intent; the trade is not
 * executed here — the next cycle re-quotes and re-runs every deterministic risk
 * check immediately before submission, and approval can never bypass those limits.
 */
export async function approveOpportunity(id: string, approver: string, note?: string): Promise<boolean> {
  const [updated] = await db
    .update(opportunities)
    .set({ status: "approved", approvedBy: approver, approvedAt: new Date(), approvalNote: note, updatedAt: new Date() })
    .where(and(eq(opportunities.id, id), eq(opportunities.status, "pending_approval")))
    .returning({ id: opportunities.id });
  return Boolean(updated);
}

export async function rejectOpportunity(id: string, note?: string): Promise<boolean> {
  const [updated] = await db
    .update(opportunities)
    .set({ status: "rejected", rejectionReason: note ?? "Rejected by operator.", updatedAt: new Date() })
    .where(and(eq(opportunities.id, id), eq(opportunities.status, "pending_approval")))
    .returning({ id: opportunities.id });
  return Boolean(updated);
}

/** Expires approvals that were neither actioned nor executed within the window. */
export async function expireStaleApprovals(config: StrategyConfig): Promise<void> {
  const cutoff = new Date(Date.now() - config.execution.approvalTimeoutMinutes * 60_000);
  await db
    .update(opportunities)
    .set({ status: "expired", rejectionReason: "Approval window expired before execution.", updatedAt: new Date() })
    .where(and(eq(opportunities.status, "pending_approval"), lt(opportunities.createdAt, cutoff)));
  await db
    .update(opportunities)
    .set({ status: "expired", rejectionReason: "Approved order expired before execution.", updatedAt: new Date() })
    .where(and(eq(opportunities.status, "approved"), lt(opportunities.approvedAt, cutoff)));
}
