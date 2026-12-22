// Proveedor Santander España (BS-10, #53). Con --connect o --launch-chrome: el usuario inicia sesión (y
// confirma la SCA) a mano y el script solo lee. Cierra el modal de publicidad con su «X» y llega a Cuentas
// por la barra superior («Tus productos» de respaldo; si el aviso no se cierra, espera a que lo cierres). Los datos llegan por la API REST de la SPA con un token
// en memoria que NUNCA se lee: se capturan las respuestas con page.on("response") mientras la página carga y pagina.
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
  SAN_API_LOG,
  SAN_HOST,
  SAN_MAX_PAGES,
  SAN_MORE_LINK_NAME,
  SAN_MSG,
  SAN_ORIGIN,
  SAN_PAUSE,
  SAN_TIMEOUTS,
} from "./config.ts";
import {
  accountFromTransactions,
  createApiLog,
  filterRange,
  iban4,
  matchSanApi,
  normalizeMovements,
  oldestDate,
  parseAccountHolder,
  parseGp,
  parseTransactionsPage,
  scrubCapture,
  toExternalAccount,
  topLevelKeys,
} from "./parse.ts";
import type { SanAccount, SanRow } from "./parse.ts";
import { dismissPromoWith, navigateToAccountsWith, SanNavFailure, verifySantanderSession } from "./session.ts";
import type { PromoResult, SanUi } from "./session.ts";
import { createSanUi } from "./ui.ts";

export type SantanderEsDeps = {
  pause?: (ctx: ProviderContext) => Promise<void>;
  ui?: (page: Page) => SanUi;
};

type SanStep = "modal" | "menu" | "gp" | "accounts" | "transactions";

const FIRST = "first";

/** ¿La respuesta es de `transactions` con ese `_offset` (null = primera página)? */
function isTransactionsResponse(r: Response, offset: string | null): boolean {
  const m = matchSanApi(r.url());
  return m?.kind === "transactions" && m.offset === offset;
}

export function createSantanderEsProvider(deps: SantanderEsDeps = {}): BankProvider {
  let page: Page | null = null;
  let gpRaw: unknown = null;
  let accountRaw: unknown = null;
  const pages = new Map<string, unknown>();
  const reads: Promise<void>[] = [];
  const apiLog = createApiLog(SAN_API_LOG);
  let ui: SanUi | null = null;
  let promo: PromoResult = "none";
  let navRoute: "top" | "products" | null = null;
  let navTrace: string[] = [];
  let accounts: SanAccount[] = [];
  let activeIban: string | null = null;

  function onResponse(r: Response): void {
    try {
      const u = new URL(r.url());
      if (u.hostname !== SAN_HOST) return;
      if (u.pathname.startsWith("/oneweb/api/")) apiLog.push(`${r.status()} ${safeUrlPath(r.url())}`);
      if (r.request().method() !== "GET" || !r.ok()) return;
      const m = matchSanApi(r.url());
      let store: ((j: unknown) => void) | null = null;
      if (m?.kind === "gp") {
        // se conserva la primera; solo se reemplaza si la guardada no parsea y la nueva sí
        store = (j) => {
          if (gpRaw === null || (parseGp(gpRaw) === null && parseGp(j) !== null)) gpRaw = j;
        };
      } else if (m?.kind === "account") store = (j) => (accountRaw = j);
      else if (m?.kind === "transactions") {
        const key = m.offset ?? FIRST;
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

  /** Modo --launch-chrome sin datos: diagnóstico local y error (sin reintentos). */
  async function failLaunchNoData(ctx: ProviderContext, p: Page, step: SanStep): Promise<never> {
    const text = await p
      .locator("body")
      .innerText({ timeout: 5_000 })
      .catch(() => "");
    const shot = await p.screenshot({ type: "png", fullPage: false, timeout: 5_000 }).catch(() => null);
    const aria = ui ? await ui.ariaSnapshot() : "";
    const snaps = ui?.diagSnapshots();
    const log = apiLog.snapshot();
    const path =
      (await ctx.diagnostics?.save({
        name: "launch-no-data",
        text,
        screenshot: shot,
        aria,
        html: snaps?.promoHtml || undefined,
        extraAria: { promo: snaps?.promoAria ?? "", nav: snaps?.navAria ?? "" },
        meta: {
          step,
          path: safeUrlPath(p.url()),
          launchedChrome: true,
          promo,
          promoClose: snaps?.promoClose ?? null,
          navRoute,
          navTrace,
          gotGp: gpRaw !== null,
          gpParsed: gpRaw !== null && parseGp(gpRaw) !== null,
          gpKeys: topLevelKeys(gpRaw),
          gotAccount: accountRaw !== null,
          gotFirstTransactions: pages.has(FIRST),
          apiResponses: log.before,
          apiResponsesAfterNav: log.after,
          apiResponsesDropped: log.dropped,
        },
      })) ?? null;
    if (path) ctx.log.info(`Diagnóstico guardado en ${path}`);
    if (step === "modal" || step === "menu") {
      throw new BankSyncError("provider", `${SAN_MSG.navFailedLaunch} Paso: ${step}.`);
    }
    throw new BankSyncError("antibot", `${SAN_MSG.antibotLaunch} Paso: ${step}.`);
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
      ui = (deps.ui ?? createSanUi)(page);
      await verifySantanderSession(ctx, page);
      // solo con la sesión ya iniciada: durante login/SCA el handler podría cerrar un diálogo de espera
      await ui.installPromoHandler();
      const pause = deps.pause ?? ((c: ProviderContext) => c.humanPause(SAN_PAUSE.min, SAN_PAUSE.max));
      await pause(ctx);
      promo = await dismissPromoWith(ui, {
        log: ctx.log,
        waitHuman: (message, done, timeoutMs) =>
          ctx.waitForHuman({ message, done, timeoutMs, kind: "manual" }),
      });
      if (promo === "still_visible") {
        if (ctx.launchedChrome === true) await failLaunchNoData(ctx, page, "modal");
        throw new BankSyncError("provider", SAN_MSG.promoBlocked);
      }
      apiLog.markNav();
      try {
        const nav = await navigateToAccountsWith(ui, () => pause(ctx));
        navRoute = nav.route;
        navTrace = nav.trace;
      } catch (e) {
        if (e instanceof SanNavFailure) navTrace = e.trace;
        const step: SanStep = (await ui.promoVisible()) ? "modal" : "menu";
        if (ctx.launchedChrome === true) await failLaunchNoData(ctx, page, step);
        throw new BankSyncError("provider", SAN_MSG.navFailed);
      }
      ctx.log.info(
        `Santander: «Cuentas» abierta por ${navRoute === "top" ? "la barra superior" : "«Tus productos»"}.`,
      );
    },

    async listAccounts(ctx): Promise<ExternalAccount[]> {
      const p = thePage();
      const waits: Promise<unknown>[] = [];
      await Promise.allSettled(reads); // respuestas que ya llegaron durante la navegación por el menú
      if (gpRaw === null) {
        waits.push(
          p
            .waitForResponse((r) => matchSanApi(r.url())?.kind === "gp", {
              timeout: SAN_TIMEOUTS.firstData,
            })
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
      const first = pages.has(FIRST) ? parseTransactionsPage(pages.get(FIRST)) : null;
      const gp = gpRaw !== null ? parseGp(gpRaw) : null;
      let accs = gp?.accounts ?? [];
      if (accs.length === 0) {
        const fb = accountFromTransactions(first);
        if (fb) {
          accs = [fb];
          ctx.log.warn(
            `Santander: la posición global no llegó o cambió de formato; se usa la cuenta de la página de Cuentas (··${iban4(fb.iban)}).`,
          );
        }
      }
      const step: SanStep | null =
        accs.length === 0 ? (gp === null ? "gp" : "accounts") : first === null ? "transactions" : null;
      if (ctx.launchedChrome === true && step !== null) await failLaunchNoData(ctx, p, step);
      if (accs.length === 0) {
        if (gpRaw === null) throw new BankSyncError("provider", SAN_MSG.noData);
        if (gp === null) throw new BankSyncError("provider", SAN_MSG.gpUnknownFormat);
        // gp parseó con 0 cuentas corrientes: se devuelve [] como hoy
      }
      accounts = accs;
      if (gp && gp.creditCount > 0) {
        ctx.log.warn(
          `Santander: hay ${gp.creditCount} tarjeta(s) de crédito; aún no se sincronizan (formato no inspeccionado).`,
        );
      }
      activeIban = first?.iban ?? (accounts.length === 1 ? accounts[0].iban : null);
      if (accounts.length > 1) {
        ctx.log.warn(
          `Santander: hay ${accounts.length} cuentas; v1 lee los movimientos de la cuenta que muestra la página de Cuentas (··${activeIban ? iban4(activeIban) : "?"}). Las demás se listan pero sin movimientos.`,
        );
      }

      if (ctx.capture.enabled) {
        if (gpRaw !== null) await ctx.capture.save("gp", scrubCapture(gpRaw, activeIban), "json");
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

        const { movements, invalid } = normalizeMovements(rows, account.currency, parseAccountHolder(accountRaw));
        if (invalid > 0) {
          ctx.log.warn(`Santander: ${invalid} movimientos con formato inesperado se omitieron.`);
        }
        ctx.log.info(`Santander: ${n} página(s), ${movements.length} movimientos leídos.`);
        return filterRange(movements, range);
      } finally {
        p.off("response", onResponse);
        await ui?.removePromoHandler();
      }
    },
  };
}
