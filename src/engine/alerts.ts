import { and, desc, eq } from "drizzle-orm";

import { db } from "@/db/client";
import { alertChannels, alertEvents } from "@/db/schema";
import type { StrategyConfig } from "@/domain/config";

export type AlertSeverity = "info" | "warning" | "critical";

const SEVERITY_RANK: Record<AlertSeverity, number> = { info: 0, warning: 1, critical: 2 };

export interface AlertInput {
  type: string;
  severity: AlertSeverity;
  title: string;
  message: string;
  dedupKey?: string;
  context?: Record<string, unknown>;
}

async function deliver(channel: typeof alertChannels.$inferSelect, alert: AlertInput): Promise<boolean> {
  try {
    if (channel.type === "webhook" || channel.type === "slack") {
      const body = channel.type === "slack"
        ? { text: `[${alert.severity.toUpperCase()}] ${alert.title}\n${alert.message}` }
        : { type: alert.type, severity: alert.severity, title: alert.title, message: alert.message, context: alert.context, at: new Date().toISOString() };
      const response = await fetch(channel.target, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      return response.ok;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Raises an operational alert. Alerts are deduplicated while an equivalent alert
 * remains open, persisted for the dashboard, and delivered to enabled channels
 * whose minimum severity and event subscription match.
 */
export async function raiseAlert(config: StrategyConfig, alert: AlertInput): Promise<void> {
  if (!config.alerts.enabled) return;
  const dedupKey = alert.dedupKey ?? `${alert.type}:${alert.title}`;

  const existing = await db.query.alertEvents.findFirst({
    where: and(eq(alertEvents.dedupKey, dedupKey), eq(alertEvents.status, "open")),
  });
  if (existing) {
    await db
      .update(alertEvents)
      .set({ message: alert.message, context: alert.context, severity: alert.severity, updatedAt: new Date() })
      .where(eq(alertEvents.id, existing.id));
    return;
  }

  const channels = await db.query.alertChannels.findMany({ where: eq(alertChannels.enabled, true) });
  const targets = channels.filter(
    (channel) =>
      SEVERITY_RANK[alert.severity] >= SEVERITY_RANK[channel.minSeverity] &&
      (channel.events.length === 0 || channel.events.includes(alert.type)),
  );

  const delivered: string[] = [];
  let deliveryError: string | undefined;
  for (const channel of targets) {
    const ok = await deliver(channel, alert);
    if (ok) {
      delivered.push(channel.id);
      await db.update(alertChannels).set({ lastDeliveryAt: new Date(), lastError: null }).where(eq(alertChannels.id, channel.id));
    } else {
      deliveryError = `Delivery to ${channel.name} failed.`;
      await db.update(alertChannels).set({ lastError: deliveryError }).where(eq(alertChannels.id, channel.id));
    }
  }

  await db.insert(alertEvents).values({
    id: crypto.randomUUID(),
    dedupKey,
    severity: alert.severity,
    type: alert.type,
    title: alert.title,
    message: alert.message,
    context: alert.context,
    status: "open",
    deliveredChannels: delivered,
    deliveryError,
  });
}

/** Resolves any open alerts matching a dedup key once the condition clears. */
export async function resolveAlert(dedupKey: string): Promise<void> {
  await db
    .update(alertEvents)
    .set({ status: "resolved", resolvedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(alertEvents.dedupKey, dedupKey), eq(alertEvents.status, "open")));
}

export async function acknowledgeAlert(id: string, by?: string): Promise<void> {
  await db
    .update(alertEvents)
    .set({ status: "acknowledged", acknowledgedAt: new Date(), acknowledgedBy: by ?? "operator", updatedAt: new Date() })
    .where(eq(alertEvents.id, id));
}

export async function listRecentAlerts(limit = 50) {
  return db.query.alertEvents.findMany({ orderBy: [desc(alertEvents.createdAt)], limit });
}
