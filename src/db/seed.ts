import { defaultStrategyConfig } from "@/domain/config";

import { db, sqlClient } from "./client";
import { configurations, engineState } from "./schema";

async function main() {
  await db
    .insert(configurations)
    .values({
      id: "default",
      name: "Balanced autonomous strategy",
      isActive: true,
      settings: defaultStrategyConfig,
    })
    .onConflictDoNothing();

  await db
    .insert(engineState)
    .values({ id: "primary", paperCash: defaultStrategyConfig.execution.paperStartingBalance })
    .onConflictDoNothing();

  console.log("Database seed completed.");
  await sqlClient.end();
}

main().catch(async (error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  await sqlClient.end();
  process.exitCode = 1;
});