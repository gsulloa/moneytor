// Cliente de base de datos de los scripts: postgres.js (TCP) + Drizzle, con transacciones reales.
// No usa src/db/index.ts (neon-http, sin transacciones interactivas y atado a Next).
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../../../src/db/schema.ts";
import { BankSyncError } from "./errors.ts";

export type ScriptDb = ReturnType<typeof drizzle<typeof schema>>;

/** DATABASE_URL_UNPOOLED ?? DATABASE_URL (conexión directa, como drizzle.config.ts). */
export function scriptDatabaseUrl(env: NodeJS.ProcessEnv): string {
  const url = env.DATABASE_URL_UNPOOLED || env.DATABASE_URL;
  if (!url) {
    throw new BankSyncError(
      "config",
      "Falta DATABASE_URL (o DATABASE_URL_UNPOOLED) en el entorno o en .env.local.",
    );
  }
  return url;
}

/** "host:puerto/base", sin credenciales, para mostrarlo al iniciar. */
export function describeDatabase(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname}${u.port ? `:${u.port}` : ""}${u.pathname}`;
  } catch {
    return "(URL inválida)";
  }
}

export function connectScriptDb(url: string): { db: ScriptDb; close: () => Promise<void> } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new BankSyncError("config", "La URL de la base de datos no es válida.");
  }
  // postgres.js enviaría channel_binding como parámetro de arranque y Neon lo rechaza.
  const sslmode = parsed.searchParams.get("sslmode");
  parsed.searchParams.delete("sslmode");
  parsed.searchParams.delete("channel_binding");
  const useSsl = (sslmode !== null && sslmode !== "disable") || parsed.hostname.endsWith(".neon.tech");
  const client = postgres(parsed.toString(), {
    max: 1,
    prepare: false,
    onnotice: () => {},
    connect_timeout: 15,
    ssl: useSsl ? "require" : false,
  });
  return { db: drizzle(client, { schema }), close: () => client.end() };
}
