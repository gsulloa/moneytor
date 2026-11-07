import { pgSchema, uuid } from "drizzle-orm/pg-core";

// La tabla la gestiona Neon Auth (Better Auth). Se declara aquí, FUERA de
// `schema.ts`, para que drizzle-kit no la incluya en las migraciones.
// No re-exportarla desde `schema.ts` ni añadir este archivo a `drizzle.config.ts`.
export const neonAuthSchema = pgSchema("neon_auth");

export const neonAuthUser = neonAuthSchema.table("user", {
  id: uuid("id").primaryKey(),
});
