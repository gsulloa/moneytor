// Modo navegador de Wise (Playwright). Login manual; los datos salen de la respuesta que la propia
// página recibe de activities/list. No se leen headers, cookies ni tokens: solo URL, status y cuerpo.
import type { Page, Response } from "playwright";
import { todayInTimeZone } from "../../../../src/lib/periods.ts";
import { BankSyncError } from "../../core/errors.ts";
import type {
  BankProvider,
  DateRange,
  ExternalAccount,
  ExternalMovement,
  ProviderContext,
} from "../../core/provider.ts";
import {
  ACTIVITY_PAGE_SIZE,
  WISE_WEB_ORIGIN,
  allTransactionsUrl,
  collectActivities,
  isLoggedInUrl,
  matchActivitiesUrl,
  matchBalancesUrl,
  normalizeActivities,
  parseActivities,
  parseWebBalances,
  parseWiseAmount,
  scrubWebCapture,
  webAccounts,
} from "./web-parse.ts";
import type { WebItem, WiseActivity } from "./web-parse.ts";

type ReqBody = { size?: unknown; since?: unknown; until?: unknown };

export type WiseWebDeps = { today?: () => string };

const NAV_TIMEOUT_MS = 60_000;
const LOGIN_CHECK_MS = 20_000;
const LOGIN_WAIT_MS = 300_000;
const ACTIVITIES_TIMEOUT_MS = 45_000;

const SESSION_EXPIRED =
  "La sesión de Wise expiró. Corre de nuevo con --headful --save-session.";

export function createWiseWebProvider(
  deps: WiseWebDeps = {},
): Pick<BankProvider, "login" | "listAccounts" | "fetchMovements"> {
  const today = deps.today ?? (() => todayInTimeZone());

  let page: Page | null = null;
  let balancesRaw: unknown = null;
  let balancesProfileId: string | null = null;
  let profileId: string | null = null;
  let items: WebItem[] | null = null;

  function onResponse(r: Response): void {
    if (r.request().method() !== "GET") return;
    const id = matchBalancesUrl(r.url());
    if (id === null || !r.ok()) return;
    r.json()
      .then((j: unknown) => {
        balancesRaw = j;
        balancesProfileId = id;
      })
      .catch(() => {});
  }

  async function fetchWindow(
    ctx: ProviderContext,
    p: Page,
    w: DateRange,
  ): Promise<{ activities: WiseActivity[]; pageSize: number }> {
    const [resp] = await Promise.all([
      p
        .waitForResponse(
          (r) => r.request().method() === "POST" && matchActivitiesUrl(r.url()) !== null,
          { timeout: ACTIVITIES_TIMEOUT_MS },
        )
        .catch(() => null),
      p.goto(allTransactionsUrl(w), { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS }),
    ]);
    if (!resp) {
      if (p.url().includes("/login")) throw new BankSyncError("auth", SESSION_EXPIRED);
      throw new BankSyncError(
        "provider",
        `Wise no devolvió movimientos para ${w.from}..${w.to} (¿cambió la página?). Corre con --headful --capture .bank-sync/captures.`,
      );
    }
    const status = resp.status();
    if (status === 401 || status === 403) throw new BankSyncError("auth", SESSION_EXPIRED);
    if (!resp.ok()) {
      throw new BankSyncError("provider", `Wise respondió ${status} al pedir movimientos.`);
    }
    const id = matchActivitiesUrl(resp.url());
    if (profileId === null) profileId = id;
    else if (id !== null && id !== profileId) {
      throw new BankSyncError("provider", "Cambió el perfil de Wise durante la corrida.");
    }
    const body: unknown = await resp.json();
    let pageSize = ACTIVITY_PAGE_SIZE;
    let req: ReqBody | null = null as ReqBody | null;
    try {
      req = resp.request().postDataJSON() as ReqBody | null;
      if (typeof req?.size === "number" && req.size > 0) pageSize = req.size;
    } catch {
      // sin cuerpo legible: se usa el tamaño por defecto
    }
    await ctx.capture.save(
      `activities-${w.from}`,
      scrubWebCapture({
        request: { since: req?.since, until: req?.until, size: req?.size },
        response: body,
      }),
    );
    return { activities: parseActivities(body), pageSize };
  }

  return {
    async login(ctx: ProviderContext): Promise<void> {
      const { page: p } = await ctx.browser();
      page = p;
      p.on("response", onResponse);
      await p.goto(`${WISE_WEB_ORIGIN}/home`, {
        waitUntil: "domcontentloaded",
        timeout: NAV_TIMEOUT_MS,
      });
      await p
        .waitForURL((u) => isLoggedInUrl(u.toString()) || u.pathname.startsWith("/login"), {
          timeout: LOGIN_CHECK_MS,
        })
        .catch(() => {});
      if (isLoggedInUrl(p.url())) {
        ctx.log.info("Wise: sesión del navegador válida.");
        return;
      }
      if (!ctx.headful) {
        throw new BankSyncError(
          "auth",
          "Wise necesita que inicies sesión a mano. Corre de nuevo con --headful --save-session: inicias sesión en la ventana del navegador y la sesión queda guardada para las próximas corridas.",
        );
      }
      await ctx.waitForHuman({
        message:
          "Inicia sesión en Wise en la ventana del navegador (Google, passkey o contraseña). El script sigue solo cuando aparezca tu inicio de Wise. Usa --save-session para no repetirlo",
        done: async () => isLoggedInUrl(p.url()),
        timeoutMs: LOGIN_WAIT_MS,
        pollMs: 2_000,
      });
      ctx.log.info("Wise: sesión iniciada.");
    },

    async listAccounts(ctx: ProviderContext): Promise<ExternalAccount[]> {
      const p = page;
      if (!p) throw new BankSyncError("provider", "El proveedor wise no inició sesión.");
      const acts = await collectActivities({
        range: ctx.range,
        today: today(),
        fetchWindow: (w) => fetchWindow(ctx, p, w),
        onWarn: (m) => ctx.log.warn(m),
        pause: () => ctx.humanPause(),
      });
      if (profileId === null) {
        throw new BankSyncError("provider", "Wise no indicó el perfil en las respuestas.");
      }
      if (balancesRaw !== null) {
        await ctx.capture.save("balances", scrubWebCapture(balancesRaw));
      }
      let currencies: string[] | null = null;
      if (balancesProfileId === profileId) {
        currencies = parseWebBalances(balancesRaw)?.map((b) => b.currency) ?? null;
      }
      if (currencies === null || currencies.length === 0) {
        const found = new Set<string>();
        for (const a of acts) {
          if (!a.primaryAmount) continue;
          try {
            found.add(parseWiseAmount(a.primaryAmount).currency);
          } catch {
            // se ignora: el normalizador reportará el formato si hace falta
          }
        }
        currencies = [...found];
        ctx.log.warn(
          "Wise: no se pudieron leer los balances; se usan las monedas de los movimientos. Corre con --capture para revisarlo.",
        );
      }
      const result = normalizeActivities(acts, {
        range: ctx.range,
        ownCurrencies: new Set(currencies),
      });
      for (const w of result.warnings) ctx.log.warn(w);
      items = result.items;
      const known = new Set(currencies);
      const orphan = new Map<string, number>();
      for (const i of items) {
        if (!known.has(i.currency)) orphan.set(i.currency, (orphan.get(i.currency) ?? 0) + 1);
      }
      for (const [cur, n] of orphan) {
        ctx.log.warn(
          `Wise: ${n} movimientos en ${cur} quedaron fuera porque no hay balance en esa moneda.`,
        );
      }
      ctx.log.info(`Wise: ${acts.length} actividades leídas.`);
      return webAccounts(profileId, currencies);
    },

    async fetchMovements(
      _ctx: ProviderContext,
      account: ExternalAccount,
    ): Promise<ExternalMovement[]> {
      if (items === null) {
        throw new BankSyncError("provider", "Wise: no se listaron las cuentas antes de pedir movimientos.");
      }
      return items.filter((i) => i.currency === account.currency).map((i) => i.movement);
    },
  };
}
