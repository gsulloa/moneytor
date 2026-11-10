// Navegación robusta: un solo reintento ante fallas transitorias de red. Nunca se usa para enviar credenciales.
import { BankSyncError } from "./errors.ts";

const TRANSIENT_RE =
  /net::ERR_(ABORTED|CONNECTION_RESET|CONNECTION_CLOSED|CONNECTION_TIMED_OUT|TIMED_OUT|NETWORK_CHANGED|EMPTY_RESPONSE|HTTP2_PROTOCOL_ERROR|HTTP_RESPONSE_CODE_FAILURE)|Timeout \d+ms exceeded/i;

export function isTransientNavError(e: unknown): boolean {
  if (e === null || typeof e !== "object") return false;
  const err = e as { name?: unknown; message?: unknown };
  if (err.name === "TimeoutError") return true;
  return typeof err.message === "string" && TRANSIENT_RE.test(err.message);
}

type ResponseLike = { status(): number } | null;
/** Respuesta de red mínima (Playwright `Response`) para capturar el estado del documento principal. */
export type NetResponseLike = {
  status(): number;
  request(): { isNavigationRequest(): boolean; frame(): { parentFrame(): unknown } | null };
};
export type GotoPage = {
  on?(event: "response", fn: (r: NetResponseLike) => void): unknown;
  off?(event: "response", fn: (r: NetResponseLike) => void): unknown;
  goto(url: string, opts: { waitUntil: "domcontentloaded"; timeout: number }): Promise<ResponseLike>;
};

/** Clasifica un fallo final de navegación por el último estado HTTP capturado del documento principal. */
export function classifyNavFailure(status: number | null, what: string): BankSyncError {
  if (status === 403 || status === 429) {
    return new BankSyncError(
      "antibot",
      `${what} bloqueó el acceso automatizado (HTTP ${status}) al cargar el sitio. Se reintenta en la próxima corrida; si persiste, corre con --headful.`,
    );
  }
  if (status !== null && status >= 500) {
    return new BankSyncError("maintenance", `${what} está en mantención o con fallas (HTTP ${status}). Intenta más tarde.`);
  }
  return new BankSyncError(
    "network",
    `No se pudo cargar el sitio de ${what} (falla de red, tiempo de espera o respuesta HTTP de error, incluso tras reintentar). Se reintenta en la próxima corrida.`,
  );
}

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
  let lastStatus: number | null = null;
  const onResponse = (r: NetResponseLike): void => {
    try {
      const req = r.request();
      if (req.isNavigationRequest() && req.frame()?.parentFrame() === null) lastStatus = r.status();
    } catch {
      /* ignorar respuestas no clasificables */
    }
  };
  page.on?.("response", onResponse);
  try {
    return await attemptLoop();
  } finally {
    page.off?.("response", onResponse);
  }

  async function attemptLoop(): Promise<ResponseLike> {
  for (let attempt = 0; ; attempt++) {
    const last = attempt >= retries;
    lastStatus = null;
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
      if (last) throw classifyNavFailure(lastStatus, what);
      opts.log?.warn(`${what}: falla de red al navegar; se reintenta una vez.`);
      await opts.pause();
    }
  }
  }
}
