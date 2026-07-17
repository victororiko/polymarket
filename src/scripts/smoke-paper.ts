import { eq } from "drizzle-orm";

import { db, sqlClient } from "@/db/client";
import { engineState, markets, opportunities, trades } from "@/db/schema";
import { PaperBroker } from "@/engine/paper-broker";
import { ensureEngineState, getActiveConfig, saveOpportunity } from "@/engine/state";
import type { MarketCandidate, TradeIntent } from "@/domain/types";

async function main() {
  console.log("Paper lifecycle smoke test started.");
  const config = structuredClone(await getActiveConfig());
  console.log("  [1/7] Active configuration loaded.");
  config.execution.mode = "paper";
  config.execution.partialFillPolicy = "all_or_none";
  const originalState = await ensureEngineState(config);
  console.log("  [2/7] Engine state loaded.");
  if (!originalState) throw new Error("Engine state was not initialized.");

  const suffix = crypto.randomUUID();
  const conditionId = `smoke-condition-${suffix}`;
  const market: MarketCandidate = {
    conditionId,
    eventId: `smoke-event-${suffix}`,
    slug: `smoke-market-${suffix}`,
    question: "Synthetic execution smoke market",
    description: "Created temporarily to verify paper execution accounting.",
    resolutionSource: "Synthetic test fixture",
    category: "Validation",
    outcomes: ["Yes", "No"],
    tokenIds: [`yes-${suffix}`, `no-${suffix}`],
    indicativePrices: [0.4, 0.6],
    liquidity: 10_000,
    volume24h: 10_000,
    endDate: new Date(Date.now() + 86_400_000),
    negRisk: false,
    tickSize: 0.01,
    feesEnabled: true,
    feeRate: 0.07,
    raw: { synthetic: true },
  };
  const book = {
    tokenId: market.tokenIds[0],
    outcome: "Yes",
    bids: [{ price: 0.39, size: 100 }],
    asks: [{ price: 0.4, size: 100 }],
    timestamp: new Date(),
  };
  const intent: TradeIntent = {
    id: crypto.randomUUID(),
    conditionId,
    eventId: market.eventId,
    strategyType: "single",
    confidence: 0.8,
    expectedEdge: 0.1,
    rationale: "Synthetic accounting validation",
    createdAt: new Date(),
    quoteCapturedAt: new Date(),
    legs: [{
      tokenId: book.tokenId,
      outcome: "Yes",
      side: "buy",
      limitPrice: 0.4,
      quantity: 50,
      notional: 20,
      book,
    }],
  };
  let tradeId: string | undefined;

  try {
    await db.insert(markets).values({
      conditionId,
      eventId: market.eventId,
      slug: market.slug,
      question: market.question,
      description: market.description,
      resolutionSource: market.resolutionSource,
      category: market.category,
      outcomes: market.outcomes,
      tokenIds: market.tokenIds,
      tickSize: market.tickSize,
      feesEnabled: market.feesEnabled,
      feeRate: market.feeRate,
      liquidity: market.liquidity,
      volume24h: market.volume24h,
      endDate: market.endDate,
      raw: market.raw,
    });
    console.log("  [3/7] Synthetic market inserted.");
    const opportunityId = await saveOpportunity(intent);
    console.log("  [4/7] Opportunity inserted.");
    const broker = new PaperBroker();
    [tradeId] = await broker.open(intent, market, config, opportunityId);
    console.log("  [5/7] Entry filled and persisted.");
    await broker.close(tradeId, {
      ...book,
      bids: [{ price: 0.6, size: 100 }],
      asks: [{ price: 0.61, size: 100 }],
      timestamp: new Date(),
    }, "smoke_test", config);
    console.log("  [6/7] Exit filled and persisted.");

    const trade = await db.query.trades.findFirst({ where: eq(trades.id, tradeId) });
    if (!trade || trade.status !== "closed") throw new Error("Paper trade did not close.");
    if (Math.abs(trade.grossRealizedPnl - 10) > 0.0000001) throw new Error(`Unexpected gross P&L ${trade.grossRealizedPnl}.`);
    if (Math.abs(trade.fees - 1.68) > 0.0000001) throw new Error(`Unexpected fees ${trade.fees}.`);
    if (Math.abs(trade.netRealizedPnl - 8.32) > 0.0000001) throw new Error(`Unexpected net P&L ${trade.netRealizedPnl}.`);
    console.log("  [7/7] Ledger assertions passed.");
    console.table([{ status: trade.status, quantity: trade.quantity, entry: trade.averageEntryPrice, exit: trade.averageExitPrice, grossPnl: trade.grossRealizedPnl, fees: trade.fees, netPnl: trade.netRealizedPnl }]);
  } finally {
    if (tradeId) await db.delete(trades).where(eq(trades.id, tradeId));
    await db.delete(opportunities).where(eq(opportunities.conditionId, conditionId));
    await db.delete(markets).where(eq(markets.conditionId, conditionId));
    await db.update(engineState).set({ paperCash: originalState.paperCash }).where(eq(engineState.id, "primary"));
    await sqlClient.end();
    console.log("Paper lifecycle smoke test cleaned up.");
  }
}

main().catch(async (error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  await sqlClient.end().catch(() => undefined);
  process.exitCode = 1;
});