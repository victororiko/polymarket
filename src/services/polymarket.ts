import { Chain, ClobClient } from "@polymarket/clob-client-v2";
import { desc, eq } from "drizzle-orm";

import { db } from "@/db/client";
import { marketSnapshots, markets } from "@/db/schema";
import type { BookLevel, MarketCandidate, MarketQuote, OutcomeBook } from "@/domain/types";

import { buildResolutionContract, detectResolution, extractFactors } from "./resolution";

const GAMMA_API = "https://gamma-api.polymarket.com";
const CLOB_API = "https://clob.polymarket.com";
let marketCache: MarketCandidate[] = [];
let marketCacheExpiresAt = 0;

const publicClobClient = new ClobClient({
  host: CLOB_API,
  chain: Chain.POLYGON,
  retryOnError: true,
  throwOnError: true,
});

function numberValue(value: unknown, fallback = 0): number {
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : fallback;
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

function dateValue(value: unknown): Date | undefined {
  if (!value) return undefined;
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function mapMarket(raw: Record<string, unknown>, event: Record<string, unknown>): MarketCandidate | undefined {
  if (
    raw.active === false ||
    raw.closed === true ||
    raw.acceptingOrders === false ||
    raw.enableOrderBook === false
  ) return undefined;
  const conditionId = String(raw.conditionId ?? raw.condition_id ?? "");
  const tokenIds = stringArray(raw.clobTokenIds ?? raw.clob_token_ids);
  const outcomes = stringArray(raw.outcomes);
  if (!conditionId || tokenIds.length < 2 || outcomes.length !== tokenIds.length) return undefined;

  const eventTags = Array.isArray(event.tags) ? event.tags : [];
  const firstTag = eventTags[0] as Record<string, unknown> | string | undefined;
  const category = typeof firstTag === "string" ? firstTag : String(firstTag?.label ?? firstTag?.slug ?? "Other");
  const feeSchedule = raw.feeSchedule as Record<string, unknown> | undefined;
  const contract = buildResolutionContract(raw);
  const resolution = detectResolution(raw, outcomes);
  const tagLabels = eventTags.map((tag) => (typeof tag === "string" ? tag : String((tag as Record<string, unknown>)?.label ?? "")));

  const candidate: MarketCandidate = {
    conditionId,
    eventId: String(event.id ?? raw.eventId ?? "") || undefined,
    slug: String(raw.slug ?? conditionId),
    question: String(raw.question ?? event.title ?? "Untitled market"),
    description: String(raw.description ?? event.description ?? "") || undefined,
    resolutionSource: String(raw.resolutionSource ?? raw.resolution_source ?? "") || undefined,
    category,
    outcomes,
    tokenIds,
    indicativePrices: stringArray(raw.outcomePrices).map((price) => numberValue(price)),
    liquidity: numberValue(raw.liquidityNum ?? raw.liquidity),
    volume24h: numberValue(raw.volume24hr ?? raw.volume24hrClob ?? raw.volume_24hr),
    endDate: dateValue(raw.endDate ?? raw.end_date_iso),
    closeTime: contract.closeTime,
    resolutionRules: contract.resolutionRules,
    resolutionRulesHash: contract.resolutionRulesHash,
    contractSnapshot: contract.contractSnapshot,
    resolvedOutcome: resolution.resolvedOutcome,
    isResolved: resolution.isResolved,
    negRisk: Boolean(raw.negRisk ?? raw.neg_risk),
    tickSize: numberValue(raw.orderPriceMinTickSize ?? raw.minimum_tick_size, 0.01),
    feesEnabled: Boolean(raw.feesEnabled ?? raw.fees_enabled),
    feeRate: numberValue(feeSchedule?.rate ?? raw.feeRate ?? raw.fee_rate),
    raw: { ...raw, eventTitle: event.title, eventTags: tagLabels },
  };
  candidate.factors = extractFactors(candidate);
  return candidate;
}

export interface DiscoveryResult {
  candidates: MarketCandidate[];
  discovered: number;
}

let lastDiscovered = 0;

async function fetchEventsPage(limit: number, offset: number): Promise<Array<Record<string, unknown>>> {
  const response = await fetch(
    `${GAMMA_API}/events?active=true&closed=false&limit=${limit}&offset=${offset}`,
    { signal: AbortSignal.timeout(20_000), cache: "no-store" },
  );
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Gamma market discovery failed with HTTP ${response.status}: ${detail.slice(0, 240)}`);
  }
  return (await response.json()) as Array<Record<string, unknown>>;
}

/**
 * Discovers active markets with cursor pagination across multiple Gamma pages so
 * lower-volume, short-horizon markets are not truncated before eligibility runs.
 * Returns the sliced candidate list plus the total discovered count for the funnel.
 */
export async function discoverCandidates(limit: number, refreshMinutes = 0, maxPages = 3): Promise<DiscoveryResult> {
  if (marketCache.length >= limit && Date.now() < marketCacheExpiresAt) {
    return { candidates: marketCache.slice(0, limit), discovered: lastDiscovered };
  }
  const perPage = 100;
  const pages = Math.max(1, Math.min(maxPages, Math.ceil((limit * 4) / perPage)));
  const events: Array<Record<string, unknown>> = [];
  for (let page = 0; page < pages; page += 1) {
    const batch = await fetchEventsPage(perPage, page * perPage);
    events.push(...batch);
    if (batch.length < perPage) break;
  }

  const byConditionId = new Map<string, MarketCandidate>();
  for (const event of events) {
    const eventMarkets = Array.isArray(event.markets) ? event.markets : [];
    for (const market of eventMarkets) {
      const candidate = mapMarket(market as Record<string, unknown>, event);
      if (candidate && !byConditionId.has(candidate.conditionId)) byConditionId.set(candidate.conditionId, candidate);
    }
  }

  marketCache = [...byConditionId.values()]
    .filter((market) => market.liquidity > 0 && market.tokenIds.length >= 2)
    .sort((left, right) => right.volume24h - left.volume24h);
  lastDiscovered = marketCache.length;
  marketCacheExpiresAt = Date.now() + refreshMinutes * 60_000;
  return { candidates: marketCache.slice(0, limit), discovered: lastDiscovered };
}

export async function discoverMarkets(limit: number, refreshMinutes = 0): Promise<MarketCandidate[]> {
  return (await discoverCandidates(limit, refreshMinutes)).candidates;
}

function mapLevels(levels: Array<{ price: string; size: string }>, side: "bids" | "asks"): BookLevel[] {
  return levels
    .map((level) => ({ price: numberValue(level.price), size: numberValue(level.size) }))
    .filter((level) => level.price > 0 && level.size > 0)
    .sort((left, right) => (side === "asks" ? left.price - right.price : right.price - left.price));
}

export async function getMarketQuote(market: MarketCandidate): Promise<MarketQuote> {
  const summaries = await Promise.all(market.tokenIds.map((tokenId) => publicClobClient.getOrderBook(tokenId)));
  const books: OutcomeBook[] = summaries.map((summary, index) => ({
    tokenId: summary.asset_id,
    outcome: market.outcomes[index] ?? `Outcome ${index + 1}`,
    bids: mapLevels(summary.bids, "bids"),
    asks: mapLevels(summary.asks, "asks"),
    timestamp: dateValue(summary.timestamp) ?? new Date(),
  }));
  const yes = books.find((book) => book.outcome.toLowerCase() === "yes");
  const no = books.find((book) => book.outcome.toLowerCase() === "no");
  const capturedAt = new Date();
  const yesBid = yes?.bids[0]?.price;
  const yesAsk = yes?.asks[0]?.price;

  return {
    conditionId: market.conditionId,
    books,
    yesBid,
    yesAsk,
    noBid: no?.bids[0]?.price,
    noAsk: no?.asks[0]?.price,
    spread: yesBid !== undefined && yesAsk !== undefined ? yesAsk - yesBid : undefined,
    feeRate: market.feeRate,
    capturedAt,
  };
}

export interface MarketPersistResult {
  contractChanged: boolean;
  previousHash?: string;
}

export async function persistMarketAndQuote(
  market: MarketCandidate,
  quote: MarketQuote,
): Promise<MarketPersistResult> {
  const existing = await db.query.markets.findFirst({ where: eq(markets.conditionId, market.conditionId) });
  const contractChanged = Boolean(
    existing?.resolutionRulesHash &&
    market.resolutionRulesHash &&
    existing.resolutionRulesHash !== market.resolutionRulesHash,
  );
  const now = quote.capturedAt;

  await db
    .insert(markets)
    .values({
      conditionId: market.conditionId,
      eventId: market.eventId,
      slug: market.slug,
      question: market.question,
      description: market.description,
      resolutionSource: market.resolutionSource,
      category: market.category,
      outcomes: market.outcomes,
      tokenIds: market.tokenIds,
      active: true,
      closed: false,
      enableOrderBook: true,
      negRisk: market.negRisk,
      feesEnabled: market.feesEnabled,
      tickSize: market.tickSize,
      feeRate: market.feeRate,
      liquidity: market.liquidity,
      volume24h: market.volume24h,
      endDate: market.endDate,
      closeTime: market.closeTime,
      resolutionRules: market.resolutionRules,
      resolutionRulesHash: market.resolutionRulesHash,
      contractSnapshot: market.contractSnapshot,
      factors: market.factors ?? [],
      firstSeenAt: now,
      lastSeenAt: now,
      tombstonedAt: null,
      lastSyncedAt: now,
      raw: market.raw,
    })
    .onConflictDoUpdate({
      target: markets.conditionId,
      set: {
        active: true,
        closed: false,
        liquidity: market.liquidity,
        volume24h: market.volume24h,
        feeRate: market.feeRate,
        description: market.description,
        resolutionSource: market.resolutionSource,
        endDate: market.endDate,
        closeTime: market.closeTime,
        outcomes: market.outcomes,
        resolutionRules: market.resolutionRules,
        resolutionRulesHash: market.resolutionRulesHash,
        contractSnapshot: market.contractSnapshot,
        resolutionContractVersion: contractChanged
          ? (existing?.resolutionContractVersion ?? 1) + 1
          : existing?.resolutionContractVersion ?? 1,
        factors: market.factors ?? [],
        lastSeenAt: now,
        tombstonedAt: null,
        lastSyncedAt: now,
        raw: market.raw,
      },
    });

  await db.insert(marketSnapshots).values({
    conditionId: market.conditionId,
    yesBid: quote.yesBid,
    yesAsk: quote.yesAsk,
    noBid: quote.noBid,
    noAsk: quote.noAsk,
    spread: quote.spread,
    liquidity: market.liquidity,
    volume24h: market.volume24h,
    book: { outcomes: quote.books },
    capturedAt: quote.capturedAt,
  });

  return { contractChanged, previousHash: existing?.resolutionRulesHash ?? undefined };
}

/** Fetches the current Gamma record for a single market by conditionId, used by settlement. */
export async function fetchMarketByConditionId(conditionId: string): Promise<MarketCandidate | undefined> {
  const response = await fetch(
    `${GAMMA_API}/markets?condition_ids=${conditionId}`,
    { signal: AbortSignal.timeout(15_000), cache: "no-store" },
  );
  if (!response.ok) return undefined;
  const rows = (await response.json()) as Array<Record<string, unknown>>;
  const raw = rows[0];
  if (!raw) return undefined;
  const eventId = String(raw.eventId ?? "");
  return mapMarket(raw, { id: eventId, title: raw.question, markets: [raw] });
}

export async function getLatestStoredQuote(conditionId: string) {
  return db.query.marketSnapshots.findFirst({
    where: eq(marketSnapshots.conditionId, conditionId),
    orderBy: [desc(marketSnapshots.capturedAt)],
  });
}

export async function checkGeoblock(): Promise<{ allowed: boolean; country?: string; region?: string }> {
  const response = await fetch("https://polymarket.com/api/geoblock", { signal: AbortSignal.timeout(10_000), cache: "no-store" });
  if (!response.ok) throw new Error(`Geoblock check failed with HTTP ${response.status}.`);
  const result = (await response.json()) as { blocked: boolean; country?: string; region?: string };
  return { allowed: !result.blocked, country: result.country, region: result.region };
}