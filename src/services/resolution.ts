import type { MarketCandidate } from "@/domain/types";

import { sha256 } from "./analysis-input";

function dateValue(value: unknown): Date | undefined {
  if (!value) return undefined;
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function numberValue(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : undefined;
}

function stringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export interface ResolutionContract {
  resolutionRules?: string;
  resolutionRulesHash: string;
  closeTime?: Date;
  contractSnapshot: Record<string, unknown>;
}

/**
 * Builds a canonical, hashable snapshot of a market's resolution contract. The
 * hash binds the exact rules, resolution source, outcomes, and end date so any
 * later change to those fields is detectable and can freeze new entries.
 */
export function buildResolutionContract(raw: Record<string, unknown>): ResolutionContract {
  const rules = String(raw.description ?? raw.resolutionRules ?? "") || undefined;
  const resolutionSource = String(raw.resolutionSource ?? raw.resolution_source ?? "") || undefined;
  const outcomes = stringArray(raw.outcomes);
  const endDate = dateValue(raw.endDate ?? raw.end_date_iso);
  const closeTime = dateValue(raw.closedTime ?? raw.closeTime ?? raw.umaEndDate) ?? endDate;

  const contractSnapshot: Record<string, unknown> = {
    question: raw.question ?? null,
    rules: rules ?? null,
    resolutionSource: resolutionSource ?? null,
    outcomes,
    endDate: endDate?.toISOString() ?? null,
    umaResolutionStatuses: raw.umaResolutionStatuses ?? null,
    resolvedBy: raw.resolvedBy ?? null,
  };
  const resolutionRulesHash = sha256(
    JSON.stringify({
      question: raw.question ?? "",
      rules: rules ?? "",
      resolutionSource: resolutionSource ?? "",
      outcomes,
      endDate: endDate?.toISOString() ?? "",
    }),
  );
  return { resolutionRules: rules, resolutionRulesHash, closeTime, contractSnapshot };
}

const STOPWORDS = new Set([
  "will",
  "the",
  "and",
  "for",
  "with",
  "before",
  "after",
  "than",
  "that",
  "this",
  "have",
  "does",
  "what",
  "when",
  "which",
  "reach",
  "above",
  "below",
  "between",
  "market",
]);

/**
 * Derives coarse risk factors used by dependency-aware portfolio risk. Factors
 * bind positions that share an event, category, or salient named entity so their
 * combined loss can be constrained even when they are distinct markets.
 */
export function extractFactors(market: MarketCandidate): string[] {
  const factors = new Set<string>();
  if (market.eventId) factors.add(`event:${market.eventId}`);
  if (market.category) factors.add(`category:${market.category.toLowerCase()}`);

  const eventTags = Array.isArray(market.raw?.eventTags) ? (market.raw.eventTags as unknown[]) : [];
  for (const tag of eventTags) {
    const label = typeof tag === "string" ? tag : String((tag as Record<string, unknown>)?.label ?? "");
    if (label) factors.add(`tag:${label.toLowerCase()}`);
  }

  const entities = market.question
    .replace(/[^A-Za-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((word) => /^[A-Z]/.test(word) && word.length > 3 && !STOPWORDS.has(word.toLowerCase()))
    .slice(0, 4);
  for (const entity of entities) factors.add(`entity:${entity.toLowerCase()}`);

  return [...factors];
}

export interface ResolutionState {
  isResolved: boolean;
  resolvedOutcome?: string;
  resolvedProbability?: number;
}

/**
 * Detects whether a Gamma market has resolved and, if so, which outcome won,
 * from terminal price vectors and UMA resolution metadata.
 */
export function detectResolution(raw: Record<string, unknown>, outcomes: string[]): ResolutionState {
  const closed = raw.closed === true;
  const prices = stringArray(raw.outcomePrices).map((price) => numberValue(price) ?? 0);
  const umaStatuses = stringArray(raw.umaResolutionStatuses);
  const umaResolved = umaStatuses.some((status) => status.toLowerCase() === "resolved");
  if (!closed && !umaResolved) return { isResolved: false };

  const winningIndex = prices.findIndex((price) => price >= 0.99);
  const losingResolved = prices.length > 0 && prices.every((price) => price <= 0.01 || price >= 0.99);
  if (winningIndex >= 0 && losingResolved) {
    return {
      isResolved: true,
      resolvedOutcome: outcomes[winningIndex] ?? `Outcome ${winningIndex + 1}`,
      resolvedProbability: 1,
    };
  }
  if (closed && prices.length > 0) {
    const best = prices.indexOf(Math.max(...prices));
    return { isResolved: true, resolvedOutcome: outcomes[best], resolvedProbability: prices[best] };
  }
  return { isResolved: closed || umaResolved };
}
