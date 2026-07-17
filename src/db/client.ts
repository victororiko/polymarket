import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { getDatabaseUrl } from "@/lib/env";

import * as schema from "./schema";

const globalDatabase = globalThis as unknown as {
  sqlClient?: ReturnType<typeof postgres>;
  database?: ReturnType<typeof drizzle<typeof schema>>;
};

export const sqlClient =
  globalDatabase.sqlClient ??
  postgres(getDatabaseUrl(), {
    max: process.env.NODE_ENV === "production" ? 10 : 3,
    idle_timeout: 20,
    connect_timeout: 15,
    prepare: false,
  });

export const db = globalDatabase.database ?? drizzle(sqlClient, { schema });

if (process.env.NODE_ENV !== "production") {
  globalDatabase.sqlClient = sqlClient;
  globalDatabase.database = db;
}