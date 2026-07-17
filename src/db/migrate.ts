import path from "node:path";

import { migrate } from "drizzle-orm/postgres-js/migrator";

import { db, sqlClient } from "./client";

async function main() {
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  console.log("Database migrations completed.");
  await sqlClient.end();
}

main().catch(async (error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  await sqlClient.end();
  process.exitCode = 1;
});