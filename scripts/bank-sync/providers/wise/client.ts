// Cliente HTTP de la API de Wise: secuencial, con backoff ante 429 y flujo SCA. Nunca registra
// el token, la firma, el OTT ni cuerpos de respuesta.
import { BankSyncError } from "../../core/errors.ts";
import type { Logger } from "../../core/provider.ts";
import { scaMissingKeyMessage } from "./sca.ts";

export const WISE_API_BASE_URL = "https://api.wise.com";
export const MAX_429_RETRIES = 3;
export type FetchLike = (
  url: string,
  init: { method: "GET"; headers: Record<string, string> },
) => Promise<Response>;
export type WiseClient = {
  listProfiles(): Promise<unknown>;
  listBalances(profileId: number): Promise<unknown>;
  getStatement(q: {
    profileId: number;
    balanceId: number;
    currency: string;
    intervalStart: string;
    intervalEnd: string;
  }): Promise<unknown>;
};

export function resolveBaseUrl(envValue: string | undefined): string {
  if (envValue === undefined || envValue === "") return WISE_API_BASE_URL;
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?\/?$/.test(envValue)) {
    return envValue.replace(/\/$/, "");
  }
  throw new BankSyncError(
    "config",
    "WISE_API_BASE_URL solo admite http://127.0.0.1 o http://localhost (es para pruebas locales).",
  );
}

export function retryDelayMs(retryAfter: string | null, attempt: number): number {
  if (retryAfter !== null && /^\d+$/.test(retryAfter)) {
    return Math.min(Math.max(Number(retryAfter), 1), 60) * 1000;
  }
  return 1000 * 2 ** attempt;
}

export function createWiseClient(opts: {
  token: string;
  baseUrl: string;
  fetchImpl: FetchLike;
  sign: ((ott: string) => string) | null;
  sleep: (ms: number) => Promise<void>;
  log: Logger;
  onSensitive?: (...values: string[]) => void;
}): WiseClient {
  const { token, baseUrl, fetchImpl, sign, sleep, log, onSensitive } = opts;

  async function request(path: string, op: string, scaCurrency?: string): Promise<unknown> {
    const base: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "User-Agent": "moneytor-bank-sync",
    };
    log.debug(`Wise GET ${op}`);
    let attempt429 = 0;
    let scaHeaders: Record<string, string> | null = null;
    for (;;) {
      let res: Response;
      try {
        res = await fetchImpl(baseUrl + path, {
          method: "GET",
          headers: { ...base, ...(scaHeaders ?? {}) },
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : "error desconocido";
        throw new BankSyncError("provider", `No se pudo conectar con Wise (${msg}).`);
      }
      if (res.ok) {
        const text = await res.text();
        try {
          return JSON.parse(text) as unknown;
        } catch {
          throw new BankSyncError("provider", `Wise devolvió una respuesta no JSON en ${op}.`);
        }
      }
      if (res.status === 429) {
        if (attempt429 >= MAX_429_RETRIES) {
          throw new BankSyncError(
            "blocked",
            "Wise está limitando las consultas (HTTP 429). Espera unos minutos y vuelve a intentar.",
          );
        }
        const delay = retryDelayMs(res.headers.get("retry-after"), attempt429);
        log.warn(`Wise limitó las consultas; reintento en ${Math.round(delay / 1000)} s.`);
        await sleep(delay);
        attempt429++;
        continue;
      }
      if (res.status === 401) {
        throw new BankSyncError(
          "auth",
          "Wise rechazó el token (401). Revisa que esté vigente y que lo copiaste completo.",
        );
      }
      if (res.status === 403) {
        const ott = res.headers.get("x-2fa-approval");
        if (ott && scaHeaders === null && scaCurrency) {
          if (!sign) throw new BankSyncError("config", scaMissingKeyMessage(scaCurrency));
          const signature = sign(ott);
          onSensitive?.(ott, signature);
          scaHeaders = { "x-2fa-approval": ott, "X-Signature": signature };
          log.info("Wise pidió SCA: firmando con tu clave privada…");
          continue;
        }
        if (scaHeaders !== null) {
          throw new BankSyncError(
            "auth",
            "Wise rechazó la firma SCA. Verifica que la clave pública subida en Wise corresponde a --private-key.",
          );
        }
        throw new BankSyncError(
          "auth",
          `Wise no permite leer ${op} con este token (403). Según la documentación de Wise, los tokens personales no pueden leer extractos salvo cuentas de EE. UU., Canadá, Australia, Nueva Zelanda, Singapur y Malasia. Revisa que el token sea de tu cuenta, o exporta el extracto desde Wise e impórtalo en /movimientos/importar. No se escribió nada.`,
        );
      }
      throw new BankSyncError("provider", `Wise respondió HTTP ${res.status} en ${op}.`);
    }
  }

  return {
    listProfiles: () => request("/v2/profiles", "perfiles"),
    listBalances: (profileId) =>
      request(`/v4/profiles/${profileId}/balances?types=STANDARD`, "balances"),
    getStatement: (q) =>
      request(
        `/v1/profiles/${q.profileId}/balance-statements/${q.balanceId}/statement.json?` +
          new URLSearchParams({
            currency: q.currency,
            intervalStart: q.intervalStart,
            intervalEnd: q.intervalEnd,
            type: "COMPACT",
          }).toString(),
        `extracto ${q.currency}`,
        q.currency,
      ),
  };
}
