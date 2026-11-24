// Proveedor Banco Falabella (cuenta corriente/vista y CMR, CLP) vía Playwright leyendo el DOM.
import { todayInTimeZone } from "../../../../src/lib/periods.ts";
import { BankSyncError } from "../../core/errors.ts";
import type {
  BankProvider,
  Credentials,
  DateRange,
  ExternalAccount,
  ExternalMovement,
  ProviderBalance,
  ProviderContext,
} from "../../core/provider.ts";
import {
  classifyCmrTables,
  mergeCmrPages,
  detectCmrGap,
  dedupeMovements,
  filterRange,
  normalizeCcRows,
  normalizeCmrRows,
  normalizeRut,
  parseHomeBalances,
  parseProductLinks,
  pickBillingDates,
  pickCcPeriods,
} from "./parse.ts";
import type { CcRowRaw, CmrRow, CmrTableRaw, ProductLink } from "./parse.ts";
import { cmrPageSizeWarnings } from "./cmr-pager.ts";
import { FALABELLA } from "./selectors.ts";
import { createPlaywrightSite } from "./site.ts";
import type { FalabellaSite } from "./site.ts";

export type FalabellaProviderDeps = {
  site?: (ctx: ProviderContext) => FalabellaSite;
  now?: () => Date;
};

export function createFalabellaProvider(deps: FalabellaProviderDeps = {}): BankProvider {
  let site: FalabellaSite | null = null;
  let loginAttempted = false;
  let products = new Map<string, ProductLink>();
  let cmrRefs: string[] = [];
  const warned: string[] = [];
  let homeBalances: ProviderBalance[] = [];
  const now = deps.now ?? (() => new Date());
  const todayCl = () => todayInTimeZone("America/Santiago", now());

  function ready(): FalabellaSite {
    if (!site) throw new BankSyncError("provider", "El proveedor falabella no inició sesión.");
    return site;
  }

  return {
    id: "falabella",
    label: "Banco Falabella",
    usesBrowser: true,
    params: [
      {
        name: "rut",
        flag: "--rut",
        env: "FALABELLA_RUT",
        secret: false,
        required: true,
        prompt: "RUT de Banco Falabella",
        description: "RUT del titular (con o sin puntos y guion)",
      },
      {
        name: "password",
        flag: "--password",
        env: "FALABELLA_PASSWORD",
        secret: true,
        required: true,
        prompt: "Clave internet de Banco Falabella",
        description: "Clave internet de Banco Falabella",
      },
    ],

    async login(ctx: ProviderContext, creds: Credentials): Promise<void> {
      if (loginAttempted) {
        throw new BankSyncError(
          "provider",
          "Ya se intentó entrar a Banco Falabella en esta corrida (máximo 1 intento).",
        );
      }
      loginAttempted = true;
      const rut = normalizeRut(creds.rut ?? "");
      const s = (deps.site ?? createPlaywrightSite)(ctx);
      await s.login({
        rut: FALABELLA.rutTypingFormat === "dash" ? rut.formatted : rut.compact,
        password: creds.password ?? "",
      });
      site = s;
      ctx.log.info("Banco Falabella: sesión iniciada.");
    },

    async listAccounts(ctx: ProviderContext): Promise<ExternalAccount[]> {
      const s = ready();
      const texts = await s.productLinkTexts();
      const links = parseProductLinks(texts);
      await ctx.capture.save("productos", texts);
      if (links.length === 0) {
        throw new BankSyncError(
          "provider",
          "No se encontraron cuentas ni tarjetas en el home de Banco Falabella. Corre con --headful --capture .bank-sync/captures.",
        );
      }
      // #116: saldos del texto del home, en la misma visita (sin navegación nueva).
      try {
        const text = (await s.homeText?.()) ?? "";
        if (ctx.capture.enabled && text) await ctx.capture.save("home-texto", text, "text");
        const r = parseHomeBalances(text, links);
        for (const w of r.warnings) ctx.log.warn(w);
        homeBalances = r.balances.map((b) => ({ ref: b.ref, report: b.report }));
      } catch {
        ctx.log.warn(
          "Banco Falabella: no se pudieron leer los saldos del home; la corrida sigue sin saldos.",
        );
      }
      products = new Map(links.map((l) => [l.account.ref, l]));
      cmrRefs = links.filter((l) => l.account.kind === "credit_card").map((l) => l.account.ref);
      ctx.log.info(
        `Banco Falabella: ${links.length} producto(s): ${links.map((l) => l.account.name).join(", ")}`,
      );
      return links.map((l) => l.account);
    },

    warnings: () => warned,

    balances: () => homeBalances,

    async fetchMovements(
      ctx: ProviderContext,
      account: ExternalAccount,
      range: DateRange,
    ): Promise<ExternalMovement[]> {
      const s = ready();
      if (!products.has(account.ref)) {
        throw new BankSyncError("provider", `Banco Falabella no listó la cuenta ${account.ref}.`);
      }
      const last4 = account.ref.split(":").pop() ?? "";

      if (account.kind === "checking") {
        const options = await s.openCc(account.ref);
        const { selections, missing } = pickCcPeriods(range, todayCl(), options);
        for (const m of missing) {
          ctx.log.warn(`Banco Falabella solo muestra 12 meses: se omite ${m}.`);
        }
        const periods: { label: string; rows: CcRowRaw[] }[] = [];
        for (const sel of selections) {
          periods.push({ label: sel.label, rows: await s.ccRows(sel.option) });
        }
        if (ctx.capture.enabled) {
          for (const p of periods) {
            await ctx.capture.save(`cc-${last4}-${p.label.replace(/[/\s]+/g, "-")}`, p.rows);
          }
          await ctx.capture.save(`cc-${last4}-tabla`, await s.htmlSnapshot("cc"), "html");
        }
        const all: ExternalMovement[] = [];
        for (const p of periods) {
          const n = normalizeCcRows(p.rows, { cmrRefs });
          for (const w of n.warnings) ctx.log.warn(w);
          all.push(...n.movements);
        }
        const result = filterRange(dedupeMovements(all), range);
        ctx.log.info(
          `${account.name}: ${result.length} movimiento(s) en ${selections.length} periodo(s).`,
        );
        return result;
      }

      if (account.kind === "credit_card") {
        const merge = (tables: CmrTableRaw[], label: string): CmrTableRaw[] => {
          const m = mergeCmrPages(tables);
          if (m.repeated > 0) {
            ctx.log.warn(
              `${account.name}: se descartaron ${m.repeated} página(s) repetida(s) de la CMR (${label}).`,
            );
          }
          return m.tables;
        };
        const ultimos = classifyCmrTables(
          merge(await s.openCmr(account.ref), "últimos movimientos"),
        );
        if (ultimos.posted.length === 0 && ultimos.pending.length === 0) {
          const msg = `${account.name}: el banco no mostró movimientos recientes de la tarjeta (sin compras en el periodo o estado de cuenta aún no publicado). La corrida sigue con los estados de cuenta facturados.`;
          ctx.log.warn(msg);
          if (!warned.includes(msg)) warned.push(msg);
        }
        const billingOptions = await s.cmrBillingOptions();
        const billings = pickBillingDates(billingOptions, range);
        ctx.log.info(
          `${account.name}: se leen ${billings.length} de ${billingOptions.length} estado(s) de cuenta: ${billings.join(", ") || "ninguno"}.`,
        );
        const facturados: { billing: string; tables: CmrTableRaw[]; rows: CmrRow[] }[] = [];
        // Las páginas se concatenan en orden y `normalizeCmrRows` corre una vez por estado de cuenta (en
        // `collect`): el índice de repetición del `external_id` cuenta sobre el estado de cuenta completo,
        // no por página (#137).
        for (const b of billings) {
          const read = await s.cmrBillingPages(b);
          const tables = merge(read.pages.flat(), `facturación ${b}`);
          const rows = classifyCmrTables(tables).posted;
          if (rows.length === 0) {
            if (read.emptyReason) {
              ctx.log.info(`CMR ${b} (${account.name}): estado de cuenta sin movimientos (${read.emptyReason}).`);
            } else {
              throw new BankSyncError(
                "provider",
                `${account.name}: el estado de cuenta ${b} se leyó con 0 filas y no hay señal de que esté vacío (monto facturado $0 o aviso «sin movimientos»). No se importa nada de Falabella en esta corrida para no perder sus compras. Corre con --headful --capture.`,
              );
            }
          }
          for (const w of cmrPageSizeWarnings(read.pages, FALABELLA.cmr.pageSize)) {
            ctx.log.warn(`${account.name}: estado de cuenta ${b}: ${w}; revisa con --headful --capture.`);
          }
          ctx.log.info(`CMR ${b} (${account.name}): ${read.pages.length} página(s), ${rows.length} fila(s).`);
          if (!read.pagerFound && rows.length >= FALABELLA.cmr.pageSize) {
            const msg = `${account.name}: el estado de cuenta ${b} muestra ${rows.length} filas pero no se encontró el paginador; podrían faltar filas. Corre con --headful --capture.`;
            ctx.log.warn(msg);
            if (!warned.includes(msg)) warned.push(msg);
          }
          facturados.push({ billing: b, tables, rows });
        }
        const latest = facturados[facturados.length - 1];
        const gap = detectCmrGap(ultimos.posted, latest ?? null, range);
        if (gap) {
          const dm = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}`;
          const msg = `${account.name}: el banco no muestra movimientos entre ${dm(gap.from)} y ${dm(gap.to)} (estado de cuenta aún no publicado). Se leerán cuando Falabella lo publique; las compras ya sincronizadas antes siguen en moneytor.`;
          ctx.log.warn(msg);
          if (!warned.includes(msg)) warned.push(msg);
        }
        if (ctx.capture.enabled) {
          await ctx.capture.save(`cmr-${last4}-ultimos`, ultimos);
          for (const f of facturados) {
            await ctx.capture.save(`cmr-${last4}-facturado-${f.billing.replace(/\//g, "-")}`, f.tables);
          }
          await ctx.capture.save(`cmr-${last4}-html`, await s.htmlSnapshot("cmr"), "html");
        }
        const all: ExternalMovement[] = [];
        const collect = (rows: CmrRow[], status: "posted" | "pending") => {
          const n = normalizeCmrRows(rows, { status, todayCl: todayCl() });
          for (const w of n.warnings) ctx.log.warn(w);
          all.push(...n.movements);
        };
        collect(ultimos.posted, "posted");
        for (const f of facturados) collect(f.rows, "posted");
        if (ctx.includePending) collect(ultimos.pending, "pending");
        else if (ultimos.pending.length > 0) {
          ctx.log.info(
            `${account.name}: ${ultimos.pending.length} pendiente(s) omitido(s) (usa --include-pending).`,
          );
        }
        const result = filterRange(dedupeMovements(all), range);
        ctx.log.info(`${account.name}: ${result.length} movimiento(s).`);
        return result;
      }

      throw new BankSyncError("provider", `Tipo de cuenta no soportado: ${account.kind}.`);
    },
  };
}
