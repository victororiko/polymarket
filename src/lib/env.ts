import fs from "node:fs";
import path from "node:path";

import { z } from "zod";

const aliases: Record<string, string> = {
  GLM_API_KEY: "ZAI_API_KEY",
  POSTGRESS_DATABASE_CONNECTION: "DATABASE_URL",
  POSTGRES_DATABASE_CONNECTION: "DATABASE_URL",
};

let cachedCredentials: Record<string, string> | undefined;

function parseCredentialFile(): Record<string, string> {
  if (cachedCredentials) return cachedCredentials;

  const credentials: Record<string, string> = {};
  const credentialPath = path.join(process.cwd(), "creds.txt");
  if (!fs.existsSync(credentialPath)) {
    cachedCredentials = credentials;
    return credentials;
  }

  for (const sourceLine of fs.readFileSync(credentialPath, "utf8").split(/\r?\n/)) {
    const line = sourceLine.trim();
    if (!line || line.startsWith("#")) continue;

    const match = line.match(/^([A-Za-z][A-Za-z0-9 _.-]*)\s*(?:=|:)\s*(.+)$/);
    if (!match) continue;

    const [, sourceKey, rawValue] = match;
    const normalizedKey = sourceKey.trim().replace(/[ .-]+/g, "_").toUpperCase();
    const key = aliases[normalizedKey] ?? normalizedKey;
    const value = rawValue.trim().replace(/^(['"])(.*)\1$/, "$2");
    credentials[key] = value;
  }

  cachedCredentials = credentials;
  return credentials;
}

export function getSecret(name: string): string | undefined {
  return process.env[name]?.trim() || parseCredentialFile()[name]?.trim();
}

export function getDatabaseUrl(): string {
  const value = getSecret("DATABASE_URL");
  if (!value) {
    throw new Error(
      "DATABASE_URL is missing. Set it in the environment or provide POSTGRESS_DATABASE_CONNECTION in creds.txt.",
    );
  }
  return value;
}

const runtimeEnvSchema = z.object({
  databaseUrl: z.string().min(1),
  zaiApiKey: z.string().min(1),
  zaiBaseUrl: z.string().url(),
  polymarketPrivateKey: z.string().optional(),
  polymarketApiKey: z.string().optional(),
  polymarketApiSecret: z.string().optional(),
  polymarketApiPassphrase: z.string().optional(),
  polymarketFunderAddress: z.string().optional(),
  polymarketSignatureType: z.coerce.number().int().min(0).max(3),
});

export type RuntimeEnv = z.infer<typeof runtimeEnvSchema>;

export function getRuntimeEnv(): RuntimeEnv {
  return runtimeEnvSchema.parse({
    databaseUrl: getDatabaseUrl(),
    zaiApiKey: getSecret("ZAI_API_KEY"),
    zaiBaseUrl: getSecret("ZAI_BASE_URL") ?? "https://api.z.ai/api/paas/v4/",
    polymarketPrivateKey: getSecret("POLYMARKET_PRIVATE_KEY"),
    polymarketApiKey: getSecret("POLYMARKET_API_KEY"),
    polymarketApiSecret: getSecret("POLYMARKET_API_SECRET"),
    polymarketApiPassphrase: getSecret("POLYMARKET_API_PASSPHRASE"),
    polymarketFunderAddress: getSecret("POLYMARKET_FUNDER_ADDRESS"),
    polymarketSignatureType: getSecret("POLYMARKET_SIGNATURE_TYPE") ?? "3",
  });
}

export function getCapabilityStatus() {
  const credentials = parseCredentialFile();
  const has = (name: string) => Boolean(process.env[name] || credentials[name]);
  return {
    database: has("DATABASE_URL"),
    ai: has("ZAI_API_KEY"),
    liveTrading:
      has("POLYMARKET_PRIVATE_KEY") &&
      has("POLYMARKET_API_KEY") &&
      has("POLYMARKET_API_SECRET") &&
      has("POLYMARKET_API_PASSPHRASE") &&
      has("POLYMARKET_FUNDER_ADDRESS"),
  };
}