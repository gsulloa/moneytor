// OAuth de escritorio de Google (PKCE + loopback): URL, callback, canje y refresh con fetch inyectado.
import { createHash, randomBytes } from "node:crypto";
import { BankSyncError } from "../../bank-sync/core/errors.ts";

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
export const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
export const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const INVALID_GRANT_MESSAGE =
  "La autorización de Gmail caducó o fue revocada. Ejecuta `pnpm receipts-sync auth`.";

export type OAuthClient = { clientId: string; clientSecret: string };

export function readOAuthClient(env: NodeJS.ProcessEnv): OAuthClient {
  const clientId = env.GMAIL_OAUTH_CLIENT_ID;
  const clientSecret = env.GMAIL_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new BankSyncError(
      "config",
      "Faltan GMAIL_OAUTH_CLIENT_ID y/o GMAIL_OAUTH_CLIENT_SECRET en .env.local (ver docs/receipts.md, Uso).",
    );
  }
  return { clientId, clientSecret };
}

export function codeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function createPkce(random: (n: number) => Buffer = randomBytes): {
  verifier: string;
  challenge: string;
  state: string;
} {
  const verifier = random(48).toString("base64url");
  const state = random(16).toString("base64url");
  return { verifier, challenge: codeChallenge(verifier), state };
}

export function buildAuthUrl(p: {
  clientId: string;
  redirectUri: string;
  challenge: string;
  state: string;
}): string {
  const u = new URL(AUTH_ENDPOINT);
  u.searchParams.set("client_id", p.clientId);
  u.searchParams.set("redirect_uri", p.redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", GMAIL_SCOPE);
  u.searchParams.set("code_challenge", p.challenge);
  u.searchParams.set("code_challenge_method", "S256");
  u.searchParams.set("state", p.state);
  u.searchParams.set("access_type", "offline");
  u.searchParams.set("prompt", "consent");
  return u.toString();
}

export function parseCallback(
  url: string,
  expectedState: string,
): { ok: true; code: string } | { ok: false; error: string; fatal: boolean } {
  let u: URL;
  try {
    u = new URL(url, "http://127.0.0.1");
  } catch {
    return { ok: false, error: "callback inválido", fatal: false };
  }
  if (u.searchParams.get("state") !== expectedState) return { ok: false, error: "state no coincide", fatal: false };
  const err = u.searchParams.get("error");
  if (err) {
    // Solo un error con el state correcto aborta; cualquier otra petición se ignora.
    return { ok: false, error: `Google respondió: ${err.replace(/[^\w.-]/g, "").slice(0, 60)}`, fatal: true };
  }
  const code = u.searchParams.get("code");
  if (!code) return { ok: false, error: "falta el code en el callback", fatal: false };
  return { ok: true, code };
}

export function tokenError(status: number, body: unknown): BankSyncError {
  const raw =
    body !== null && typeof body === "object" && "error" in body
      ? (body as { error: unknown }).error
      : null;
  const error = typeof raw === "string" ? raw.replace(/[^\w.-]/g, "").slice(0, 60) : "";
  if (error === "invalid_grant") return new BankSyncError("auth", INVALID_GRANT_MESSAGE);
  if (error === "invalid_client" || error === "unauthorized_client") {
    return new BankSyncError(
      "config",
      "Google rechazó el cliente OAuth; revisa GMAIL_OAUTH_CLIENT_ID y GMAIL_OAUTH_CLIENT_SECRET.",
    );
  }
  if (status === 429 || status >= 500) {
    return new BankSyncError("network", `Google no respondió (HTTP ${status}). Intenta más tarde.`);
  }
  return new BankSyncError(
    "auth",
    `Google rechazó la autorización (HTTP ${status}${error ? `, ${error}` : ""}).`,
  );
}

async function postToken(f: typeof fetch, params: Record<string, string>): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await f(TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params),
    });
  } catch {
    throw new BankSyncError("network", "No se pudo conectar con Google.");
  }
  if (!res.ok) throw tokenError(res.status, await res.json().catch(() => null));
  const json: unknown = await res.json().catch(() => null);
  return json !== null && typeof json === "object" ? (json as Record<string, unknown>) : {};
}

export async function exchangeCode(
  f: typeof fetch,
  p: OAuthClient & { code: string; verifier: string; redirectUri: string },
): Promise<{ refreshToken: string; accessToken: string }> {
  const json = await postToken(f, {
    grant_type: "authorization_code",
    code: p.code,
    client_id: p.clientId,
    client_secret: p.clientSecret,
    redirect_uri: p.redirectUri,
    code_verifier: p.verifier,
  });
  const refreshToken = json.refresh_token;
  const accessToken = json.access_token;
  if (typeof refreshToken !== "string" || refreshToken === "") {
    throw new BankSyncError(
      "auth",
      "Google no devolvió un refresh token. Revoca el acceso de la app en https://myaccount.google.com/permissions y vuelve a ejecutar `pnpm receipts-sync auth`.",
    );
  }
  const scopes = typeof json.scope === "string" ? json.scope.split(" ") : [];
  if (!scopes.includes(GMAIL_SCOPE)) {
    throw new BankSyncError(
      "auth",
      "No se concedió el permiso de lectura de Gmail; vuelve a autorizar marcando la casilla.",
    );
  }
  if (typeof accessToken !== "string" || accessToken === "") {
    throw new BankSyncError("auth", "Google no devolvió un access token.");
  }
  return { refreshToken, accessToken };
}

export async function refreshAccessToken(
  f: typeof fetch,
  p: OAuthClient & { refreshToken: string },
): Promise<string> {
  const json = await postToken(f, {
    grant_type: "refresh_token",
    refresh_token: p.refreshToken,
    client_id: p.clientId,
    client_secret: p.clientSecret,
  });
  const t = json.access_token;
  if (typeof t !== "string" || t === "") {
    throw new BankSyncError("auth", "Google no devolvió un access token.");
  }
  return t;
}
