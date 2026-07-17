import { desc, like } from "drizzle-orm";

import { db, sqlClient } from "@/db/client";
import { analyses, markets } from "@/db/schema";

async function main() {
  const [latestAnalysis, smokeMarkets] = await Promise.all([
    db.query.analyses.findFirst({ orderBy: [desc(analyses.createdAt)] }),
    db.query.markets.findMany({ where: like(markets.slug, "smoke-market-%") }),
  ]);
  if (!latestAnalysis) throw new Error("No persisted structured analysis was found.");
  if (smokeMarkets.length) throw new Error(`${smokeMarkets.length} synthetic paper market fixture(s) remain.`);

  console.table([{
    model: latestAnalysis.model,
    decision: latestAnalysis.decision,
    confidence: latestAnalysis.confidence,
    sources: latestAnalysis.sourceUrls.length,
    createdAt: latestAnalysis.createdAt.toISOString(),
    paperFixtures: smokeMarkets.length,
  }]);
  await sqlClient.end();
}

main().catch(async (error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  await sqlClient.end().catch(() => undefined);
  process.exitCode = 1;
});