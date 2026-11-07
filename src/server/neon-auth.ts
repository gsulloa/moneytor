import { createNeonAuth } from "@neon/auth/next/server";

type NeonAuth = ReturnType<typeof createNeonAuth>;

let _auth: NeonAuth | undefined;

/**
 * Instancia perezosa de Neon Auth. No lee env al importar, así `next build`
 * pasa sin variables. No importa "server-only" porque también la usa src/proxy.ts.
 */
export function getAuth(): NeonAuth {
  if (_auth) return _auth;
  const baseUrl = process.env.NEON_AUTH_BASE_URL;
  const secret = process.env.NEON_AUTH_COOKIE_SECRET;
  if (!baseUrl || !secret) {
    throw new Error(
      "NEON_AUTH_BASE_URL o NEON_AUTH_COOKIE_SECRET no están definidas. Copia .env.example a .env.local o ejecuta `vercel env pull`. / Neon Auth env vars are not set.",
    );
  }
  _auth = createNeonAuth({ baseUrl, cookies: { secret } });
  return _auth;
}
