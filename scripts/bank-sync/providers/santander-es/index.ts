// Proveedor Santander España (BS-10, #53). Con --connect o --launch-chrome: el usuario inicia sesión (y
// confirma la SCA) a mano y el script solo lee. Llega a Cuentas por el menú lateral. Los datos llegan por la API REST de la SPA con un token en memoria que
// NUNCA se lee: se capturan las respuestas con page.on("response") mientras la página carga y pagina.
// No hay page.goto a la API, ni fetch desde la página, ni lectura de storage/cookies/headers.
import type { Page, Response } from "playwright";
import { safeUrlPath } from "../../core/diagnostics.ts";
import { BankSyncError } from "../../core/errors.ts";
import type {
  BankProvider,
  DateRange,
  ExternalAccount,
  ExternalMovement,
  ProviderContext,
} from "../../core/provider.ts";
import {
  SAN_API,
  SAN_HOST,
  SAN_MAX_API_LOG,
  SAN_MAX_PAGES,
  SAN_MORE_LINK_NAME,
  SAN_MSG,
  SAN_ORIGIN,
  SAN_PAUSE,
  SAN_TIMEOUTS,
} from "./config.ts";
import {
  filterRange,
  iban4,
  normalizeMovements,
  oldestDate,
  parseGp,
  parseTransactionsPage,
  scrubCapture,
  toExternalAccount,
} from "./parse.ts";
import type { SanAccount, SanRow } from "./parse.ts";
import { navigateToAccounts, verifySantanderSession } from "./session.ts";

export type SantanderEsDeps = { pause?: (ctx: ProviderContext) => Promise<void> };

const FIRST = "first";

/** ¿La respuesta es de `transactions` con ese `_offset` (null = primera página)? */
function isTransactionsResponse(r: Response, offset: string | null): boolean {
  try {
    const u = new URL(r.url());
    return (
      u.hostname === SAN_HOST &&
      SAN_API.transactions.test(u.pathname) &&
      u.searchParams.get("_offset") === offset
    );
  } catch {
    return false;
  }
}

export function createSantanderEsProvider(deps: SantanderEsDeps = {}): BankProvider {
  let page: Page | null = null;
  let gpRaw: unknown = null;
  let accountRaw: unknown = null;
  const pages = new Map<string, unknown>();
  const reads: Promise<void>[] = [];
  const apiLog: string[] = [];
  let accounts: SanAccount[] = [];
  let activeIban: string | null = null;

  function onResponse(r: Response): void {
    try {
      const u = new URL(r.url());
      if (u.hostname !== SAN_HOST) return;
      if (u.pathname.startsWith("/oneweb/api/") && apiLog.length < SAN_MAX_API_LOG) {
        apiLog.push(`${r.status()} ${safeUrlPath(r.url())}`);
      }
      if (r.request().method() !== "GET" || !r.ok()) return;
      let store: ((j: unknown) => void) | null = null;
      if (SAN_API.gp.test(u.pathname)) store = (j) => (gpRaw = j);
      else if (SAN_API.account.test(u.pathname)) store = (j) => (accountRaw = j);
      else if (SAN_API.transactions.test(u.pathname)) {
        const key = u.searchParams.get("_offset") ?? FIRST;
        store = (j) => pages.set(key, j);
      }
      if (!store) return;
      const save = store;
      reads.push(
        r.json().then(
          (j: unknown) => save(j),
          () => {},
        ),
      );
    } catch {
      // respuesta sin cuerpo legible: se ignora
    }
  }

  function thePage(): Page {
    if (!page) throw new BankSyncError("provider", "El proveedor santander-es no inició sesión.");
    return page;
  }

  /** Modo --launch-chrome sin datos: diagnóstico local y antibot. Sin reintentos. */
  async function failLaunchNoData(
    ctx: ProviderContext,
    p: Page,
    step: "menu" | "data",
  ): Promise<never> {
    const text = await p
      .locator("body")
      .innerText({ timeout: 5_000 })
      .catch(() => "");
    const shot = await p.screenshot({ type: "png", fullPage: false, timeout: 5_000 }).catch(() => null);
    const path =
      (await ctx.diagnostics?.save({
        name: "launch-no-data",
        text,
        screenshot: shot,
        meta: {
          step,
          path: safeUrlPath(p.url()),
          launchedChrome: true,
          gotGp: gpRaw !== null,
          gotFirstTransactions: pages.has(FIRST),
          apiResponses: [...apiLog],
        },
      })) ?? null;
    if (path) ctx.log.info(`Diagnóstico guardado en ${path}`);
    throw new BankSyncError("antibot", SAN_MSG.antibotLaunch);
  }

  return {
    id: "santander-es",
    label: "Santander España",
    usesBrowser: true,
    params: [],

    async login(ctx) {
      if (!ctx.connected && ctx.launchedChrome !== true) {
        throw new BankSyncError("config", SAN_MSG.needsConnect);
      }
      page = (await ctx.browser()).page;
      page.on("response", onResponse);
      await verifySantanderSession(ctx, page);
      const pause = deps.pause ?? ((c: ProviderContext) => c.humanPause(SAN_PAUSE.min, SAN_PAUSE.max));
      await pause(ctx);
      try {
        await navigateToAccounts(page, () => pause(ctx));
      } catch {
        if (ctx.launchedChrome === true) await failLaunchNoData(ctx, page, "menu");
        throw new BankSyncError("provider", SAN_MSG.noData);
      }
    },

    async listAccounts(ctx): Promise<ExternalAccount[]> {
      const p = thePage();
      const waits: Promise<unknown>[] = [];
      await Promise.allSettled(reads); // respuestas que ya llegaron durante la navegación por el menú
      if (gpRaw === null) {
        waits.push(
          p
            .waitForResponse(
              (r) => {
                try {
                  const u = new URL(r.url());
                  return u.hostname === SAN_HOST && SAN_API.gp.test(u.pathname);
                } catch {
                  return false;
                }
              },
              { timeout: SAN_TIMEOUTS.firstData },
            )
            .catch(() => null),
        );
      }
      if (!pages.has(FIRST)) {
        waits.push(
          p
            .waitForResponse((r) => isTransactionsResponse(r, null), {
              timeout: SAN_TIMEOUTS.firstData,
            })
            .catch(() => null),
        );
      }
      await Promise.all(waits);
      await Promise.allSettled(reads);
      if (ctx.launchedChrome === true && (gpRaw === null || !pages.has(FIRST))) {
        await failLaunchNoData(ctx, p, "data");
      }
      if (gpRaw === null) throw new BankSyncError("provider", SAN_MSG.noData);

      const gp = parseGp(gpRaw);
      if (!gp) throw new BankSyncError("provider", SAN_MSG.unknownFormat);
      accounts = gp.accounts;
      if (gp.creditCount > 0) {
        ctx.log.warn(
          `Santander: hay ${gp.creditCount} tarjeta(s) de crédito; aún no se sincronizan (formato no inspeccionado).`,
        );
      }
      const first = pages.has(FIRST) ? parseTransactionsPage(pages.get(FIRST)) : null;
      activeIban = first?.iban ?? (accounts.length === 1 ? accounts[0].iban : null);
      if (accounts.length > 1) {
        ctx.log.warn(
          `Santander: hay ${accounts.length} cuentas; v1 lee los movimientos de la cuenta que muestra la página de Cuentas (··${activeIban ? iban4(activeIban) : "?"}). Las demás se listan pero sin movimientos.`,
        );
      }

      if (ctx.capture.enabled) {
        await ctx.capture.save("gp", scrubCapture(gpRaw, activeIban), "json");
        if (accountRaw !== null) {
          await ctx.capture.save("account", scrubCapture(accountRaw, activeIban), "json");
        }
      }
      return accounts.map(toExternalAccount);
    },

    async fetchMovements(ctx, account, range: DateRange): Promise<ExternalMovement[]> {
      const p = thePage();
      const san = accounts.find((a) => a.ref === account.ref);
      if (!san || san.iban !== activeIban) return [];
      try {
        const rows: SanRow[] = [];
        let key = FIRST;
        let n = 0;
        for (;;) {
          n++;
          const parsed = parseTransactionsPage(pages.get(key));
          if (!parsed) throw new BankSyncError("provider", SAN_MSG.unknownFormat);
          if (parsed.scaRequired) throw new BankSyncError("second_factor", SAN_MSG.sca);
          rows.push(...parsed.rows);
          if (ctx.capture.enabled) {
            await ctx.capture.save(`transactions-${n}`, scrubCapture(pages.get(key), activeIban), "json");
          }
          if (!parsed.next) break;
          const oldest = oldestDate(parsed.rows);
          if (oldest !== null && oldest < range.from) break;
          if (n >= SAN_MAX_PAGES) {
            ctx.log.warn(`Santander: se alcanzó el máximo de ${SAN_MAX_PAGES} páginas; hay movimientos más antiguos sin leer.`);
            break;
          }

          await (deps.pause ?? ((c) => c.humanPause(SAN_PAUSE.min, SAN_PAUSE.max)))(ctx);
          const offset = new URL(parsed.next, SAN_ORIGIN).searchParams.get("_offset");
          if (!offset) break;
          const link = p.getByRole("link", { name: SAN_MORE_LINK_NAME, exact: true });
          if ((await link.count()) === 0) {
            ctx.log.info("Santander: no hay más movimientos que cargar.");
            break;
          }
          await Promise.all([
            p
              .waitForResponse((r) => isTransactionsResponse(r, offset), {
                timeout: SAN_TIMEOUTS.page,
              })
              .catch(() => null),
            link.first().click(),
          ]);
          await Promise.allSettled(reads);
          if (!pages.has(offset)) {
            ctx.log.warn(
              "Santander: la página siguiente no llegó; se usan los movimientos cargados hasta ahora.",
            );
            break;
          }
          key = offset;
        }

        const { movements, invalid } = normalizeMovements(rows, account.currency);
        if (invalid > 0) {
          ctx.log.warn(`Santander: ${invalid} movimientos con formato inesperado se omitieron.`);
        }
        ctx.log.info(`Santander: ${n} página(s), ${movements.length} movimientos leídos.`);
        return filterRange(movements, range);
      } finally {
        p.off("response", onResponse);
      }
    },
  };
}
