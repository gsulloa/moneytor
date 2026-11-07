"use client";
import { createAuthClient } from "@neon/auth/next";

let _client: ReturnType<typeof createAuthClient> | undefined;
/** Crear solo en el navegador (dentro de handlers), nunca en el import. */
export function getAuthClient() {
  return (_client ??= createAuthClient());
}
