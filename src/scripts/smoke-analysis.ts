import { sqlClient } from "@/db/client";
import { getActiveConfig } from "@/engine/state";
import { discoverMarkets, getMarketQuote, persistMarketAndQuote } from "@/services/polymarket";
import { getOrCreateAnalysis, searchMarketNews } from "@/services/zai";

async function main() {
  console.log("Live market analysis smoke test started.");
  const config = structuredClone(await getActiveConfig());
  console.log("  [1/5] Active configuration loaded.");
  config.analysis.newsResultCount = 1;
  config.analysis.maxTokens = 256;
  config.analysis.reasoningEffort = "low";
  config.analysis.temperature = 0.1;
  config.signals.minExpectedEdgePct = 1;

  const candidates = await discoverMarkets(10);
  console.log(`  [2/5] Discovered ${candidates.length} active candidates.`);
  let selected: Awaited<ReturnType<typeof getMarketQuote>> | undefined;
  let market = candidates[0];
  for (const candidate of candidates) {
    try {
      const quote = await getMarketQuote(candidate);
      if (quote.books.every((book) => book.bids.length && book.asks.length)) {
        market = candidate;
        selected = quote;
        break;
      }
    } catch {
      // Try the next active market.
    }
  }
  if (!market || !selected) throw new Error("No active market with a two-sided executable book was available.");
  console.log("  [3/5] Two-sided executable order book selected.");

  try {
    await persistMarketAndQuote(market, selected);
    const progress = setInterval(() => console.log("        Z.AI research pipeline is still running..."), 1_000);
    try {
      const evidence = await searchMarketNews(market, config);
      console.log(`  [4/5] Retrieved ${evidence.length} fresh cited sources.`);
      const { result: analysis, reused, degraded } = await getOrCreateAnalysis(market, selected, evidence, config);
      console.log("  [5/5] Structured GLM analysis validated and persisted.");
      console.table([{
        market: market.question.slice(0, 70),
        evidence: evidence.length,
        decision: analysis.decision,
        confidence: analysis.confidence,
        fairProbability: analysis.fairProbability,
        latencyMs: analysis.latencyMs,
        model: analysis.model,
        reused,
        degraded,
      }]);
    } finally {
      clearInterval(progress);
    }
  } finally {
    await sqlClient.end();
  }
}

main().catch(async (error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  await sqlClient.end().catch(() => undefined);
  process.exitCode = 1;
});