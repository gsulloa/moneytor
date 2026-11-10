// Navegación robusta: un solo reintento ante fallas transitorias de red. Nunca se usa para enviar credenciales.
import { BankSyncError } from "./errors.ts";

const TRANSIENT_RE =
  /net::ERR_(ABORTED|CONNECTION_RESET|CONNECTION_CLOSED|CONNECTION_TIMED_OUT|TIMED_OUT|NETWORK_CHANGED|EMPTY_RESPONSE|HTTP2_PROTOCOL_ERROR)|Timeout \d+ms exceeded/i;

export function isTransientNavError(e: unknown): boolean {
  if (e === null || typeof e !== "object") return false;
  const err = e as { name?: unknown; message?: unknown };
  if (err.name === "TimeoutError") return true;
  return typeof err.message === "string" && TRANSIENT_RE.test(err.message);
}

type ResponseLike = { status(): number } | null;
export type GotoPage = {
  goto(url: string, opts: { waitUntil: "domcontentloaded"; timeout: number }): Promise<ResponseLike>;
};

/**
 * goto con 1 reintento ante errores transitorios o HTTP 5xx. Si tras el reintento sigue fallando por red,
 * lanza BankSyncError("network"). Una respuesta 5xx final se devuelve para que el llamador la clasifique.
 */
export async function gotoWithRetry(
  page: GotoPage,
  url: string,
  opts: {
    timeoutMs: number;
    retries?: number; // por defecto 1
    pause: () => Promise<void>;
    log?: { warn(m: string): void };
    what?: string;
  },
): Promise<ResponseLike> {
  const retries = opts.retries ?? 1;
  const what = opts.what ?? "Banco";
  for (let attempt = 0; ; attempt++) {
    const last = attempt >= retries;
    try {
      const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: opts.timeoutMs });
      if (resp !== null && resp.status() >= 500 && !last) {
        opts.log?.warn(`${what}: el sitio respondió ${resp.status()}; se reintenta una vez.`);
        await opts.pause();
        continue;
      }
      return resp;
    } catch (e) {
      if (!isTransientNavError(e)) throw e;
      if (last) {
        throw new BankSyncError(
          "network",
          `No se pudo cargar el sitio de ${what} (falla de red o tiempo de espera, incluso tras reintentar). Se reintenta en la próxima corrida.`,
        );
      }
      opts.log?.warn(`${what}: falla de red al navegar; se reintenta una vez.`);
      await opts.pause();
    }
  }
}
