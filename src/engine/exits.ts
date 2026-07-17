import { and, desc, eq, gte } from "drizzle-orm";

import { db } from "@/db/client";
import { analyses, markets, trades } from "@/db/schema";
import type { StrategyConfig } from "@/domain/config";
import type { MarketCandidate } from "@/domain/types";

import type { Broker } from "./broker";
import { getMarketQuote } from "@/services/polymarket";

function toCandidate(row: typeof markets.$inferSelect): MarketCandidate {
  return {
    conditionId: row.conditionId,
    eventId: row.eventId ?? undefined,
    slug: row.slug,
    question: row.question,
    description: row.description ?? undefined,
    resolutionSource: row.resolutionSource ?? undefined,
    category: row.category ?? undefined,
    outcomes: row.outcomes,
    tokenIds: row.tokenIds,
    indicativePrices: [],
    liquidity: row.liquidity,
    volume24h: row.volume24h,
    endDate: row.endDate ?? undefined,
    negRisk: row.negRisk,
    tickSize: row.tickSize,
    feesEnabled: row.feesEnabled,
    feeRate: row.feeRate,
    raw: row.raw ?? {},
  };
}

export async function manageOpenPositions(broker: Broker, config: StrategyConfig) {
  if (!config.exits.autoCloseEnabled) return;
  const rows = await db
    .select({ trade: trades, market: markets })
    .from(trades)
    .innerJoin(markets, eq(trades.conditionId, markets.conditionId))
    .where(and(eq(trades.status, "open"), eq(trades.mode, config.execution.mode)));
  const quoteCache = new Map<string, Awaited<ReturnType<typeof getMarketQuote>>>();

  async function quoteFor(row: (typeof rows)[number]) {
    let quote = quoteCache.get(row.market.conditionId);
    if (!quote) {
      quote = await getMarketQuote(toCandidate(row.market));
      quoteCache.set(row.market.conditionId, quote);
    }
    return quote;
  }

  const arbitrageGroups = new Map<string, Array<(typeof rows)[number]>>();
  for (const row of rows.filter((item) => item.trade.strategyType === "arbitrage")) {
    const groupId = row.trade.opportunityId ?? row.trade.id;
    arbitrageGroups.set(groupId, [...(arbitrageGroups.get(groupId) ?? []), row]);
  }

  for (const group of arbitrageGroups.values()) {
    const quote = await quoteFor(group[0]);
    const books = new Map<string, (typeof quote.books)[number]>();
    let entryValue = 0;
    let currentValue = 0;

    for (const row of group) {
      const book = quote.books.find((candidate) => candidate.tokenId === row.trade.tokenId);
      const currentBid = book?.bids[0]?.price;
      if (!book || currentBid === undefined) continue;
      books.set(row.trade.id, book);
      entryValue += row.trade.openQuantity * row.trade.averageEntryPrice;
      currentValue += row.trade.openQuantity * currentBid;
      await db
        .update(trades)
        .set({
          currentBid,
          markedAt: new Date(),
          unrealizedPnl: (currentBid - row.trade.averageEntryPrice) * row.trade.openQuantity,
          updatedAt: new Date(),
        })
        .where(eq(trades.id, row.trade.id));
    }

    if (books.size !== group.length || entryValue <= 0) continue;
    const pnlPct = (currentValue - entryValue) / entryValue;
    const oldestEntry = Math.min(...group.map((row) => row.trade.openedAt.getTime()));
    const ageMinutes = (Date.now() - oldestEntry) / 60_000;
    const minutesToResolution = group[0].market.endDate
      ? (group[0].market.endDate.getTime() - Date.now()) / 60_000
      : Number.POSITIVE_INFINITY;
    const reason =
      pnlPct >= config.exits.targetProfitPct
        ? "complete_set_target"
        : pnlPct <= -config.exits.stopLossPct
          ? "complete_set_stop"
          : ageMinutes >= config.exits.maxPositionAgeMinutes
            ? "complete_set_maximum_age"
            : minutesToResolution <= config.exits.closeBeforeResolutionMinutes
              ? "complete_set_resolution_proximity"
              : undefined;

    if (reason) {
      for (const row of group) {
        await broker.close(row.trade.id, books.get(row.trade.id)!, reason, config);
      }
    }
  }

  for (const row of rows.filter((item) => item.trade.strategyType === "single")) {
    const quote = await quoteFor(row);
    const book = quote.books.find((candidate) => candidate.tokenId === row.trade.tokenId);
    const currentBid = book?.bids[0]?.price;
    if (!book || currentBid === undefined || row.trade.averageEntryPrice <= 0) continue;

    const pnlPct = (currentBid - row.trade.averageEntryPrice) / row.trade.averageEntryPrice;
    const highestPrice = Math.max(row.trade.highestPrice ?? row.trade.averageEntryPrice, currentBid);
    const trailingDrawdown = highestPrice > 0 ? (highestPrice - currentBid) / highestPrice : 0;
    const ageMinutes = (Date.now() - row.trade.openedAt.getTime()) / 60_000;
    const minutesToResolution = row.market.endDate ? (row.market.endDate.getTime() - Date.now()) / 60_000 : Number.POSITIVE_INFINITY;
    let reason: string | undefined;
    if (pnlPct >= config.exits.targetProfitPct) reason = "target_profit";
    else if (pnlPct <= -config.exits.stopLossPct) reason = "stop_loss";
    else if (config.exits.trailingStopEnabled && highestPrice > row.trade.averageEntryPrice && trailingDrawdown >= config.exits.trailingStopPct) reason = "trailing_stop";
    else if (ageMinutes >= config.exits.maxPositionAgeMinutes) reason = "maximum_age";
    else if (minutesToResolution <= config.exits.closeBeforeResolutionMinutes) reason = "resolution_proximity";

    if (!reason && config.exits.closeOnConfidenceReversal) {
      const latestAnalysis = await db.query.analyses.findFirst({
        where: and(
          eq(analyses.conditionId, row.trade.conditionId),
          gte(analyses.createdAt, row.trade.openedAt),
        ),
        orderBy: [desc(analyses.createdAt)],
      });
      const reversesPosition =
        (row.trade.outcome.toLowerCase() === "yes" && latestAnalysis?.decision === "buy_no") ||
        (row.trade.outcome.toLowerCase() === "no" && latestAnalysis?.decision === "buy_yes");
      if (reversesPosition && latestAnalysis!.confidence >= config.exits.reversalConfidenceThreshold) {
        reason = "confidence_reversal";
      }
    }

    await db
      .update(trades)
      .set({
        highestPrice,
        currentBid,
        markedAt: new Date(),
        unrealizedPnl: (currentBid - row.trade.averageEntryPrice) * row.trade.openQuantity,
        updatedAt: new Date(),
      })
      .where(eq(trades.id, row.trade.id));
    if (reason) await broker.close(row.trade.id, book, reason, config);
  }
}