// Proveedor Banco de Chile: Playwright solo para el login; después, la API JSON interna del portal.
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
import { createBchClient } from "./client.ts";
import type { BchClient, BchTransport } from "./client.ts";
import type { BchCardMeta, BchCheckingMeta, BchHolder } from "./endpoints.ts";
import { loginWithBrowser } from "./portal.ts";
import {
  bchAccounts,
  cartolaWindows,
  epochToChileDate,
  mergeCardMovements,
  normalizeBilledInternacional,
  parseCartolaAvailable,
  normalizeBilledNacional,
  normalizeCartola,
  normalizeRut,
  normalizeUnbilled,
  parseBillingDates,
  parseConfig,
  parseDataInicial,
  parseProducts,
  scrubForCapture,
  selectBillingPeriods,
} from "./parse.ts";
import type { BchProducts, CardRow } from "./parse.ts";

export type BancoChileProviderDeps = {
  openSession?: (ctx: ProviderContext, rut: string, password: string) => Promise<BchTransport>;
};

type RefEntry =
  | { kind: "cc"; acc: BchCheckingMeta }
  | { kind: "tc"; card: BchCardMeta; currency: "CLP" | "USD" };
type Unbilled = ReturnType<typeof normalizeUnbilled>;
type Dates = ReturnType<typeof parseBillingDates>;
type CardCache = {
  unbilled?: Promise<Unbilled>;
  dates?: Promise<Dates>;
  nac?: Promise<CardRow[]>;
  int?: Promise<CardRow[]>;
};

export function createBancoChileProvider(deps: BancoChileProviderDeps = {}): BankProvider {
  const openSession = deps.openSession ?? loginWithBrowser;

  let client: BchClient | null = null;
  let holder: BchHolder | null = null;
  let products: BchProducts | null = null;
  let nombreCompleto: string | null = null;
  let loginAttempted = false;
  const byRef = new Map<string, RefEntry>();
  // #116: saldo disponible de la cartola de cada cuenta corriente (clave: ref).
  const balanceReports = new Map<string, ProviderBalance>();
  const cardCache = new Map<string, CardCache>();

  function ready(): { client: BchClient; holder: BchHolder } {
    if (!client || !holder || !products) {
      throw new BankSyncError("provider", "El proveedor bancochile no inició sesión.");
    }
    return { client, holder };
  }

  async function cardMovements(
    ctx: ProviderContext,
    c: BchClient,
    h: BchHolder,
    card: BchCardMeta,
    currency: "CLP" | "USD",
    range: DateRange,
  ): Promise<ExternalMovement[]> {
    let cache = cardCache.get(card.idTarjeta);
    if (!cache) {
      cache = {};
      cardCache.set(card.idTarjeta, cache);
    }
    const cc = cache;

    cc.unbilled ??= (async () => {
      const raw = await c.noFacturados(card);
      await ctx.capture.save(`no-facturados-${card.last4}`, scrubForCapture(raw));
      return normalizeUnbilled(raw);
    })();
    const unbilled = await cc.unbilled;

    let billed: CardRow[] = [];
    if (unbilled.fechaFacturacionAnterior === null || range.from <= unbilled.fechaFacturacionAnterior) {
      cc.dates ??= (async () => {
        const raw = await c.fechasFacturacion(card, h);
        await ctx.capture.save(`fechas-facturacion-${card.last4}`, scrubForCapture(raw));
        return parseBillingDates(raw);
      })();
      const dates = await cc.dates;
      if (dates.numeroCuenta === null) {
        ctx.log.warn(
          `Banco de Chile no entregó el estado de cuenta de la tarjeta ****${card.last4}; solo se sincronizan los no facturados.`,
        );
      } else {
        const numeroCuenta = dates.numeroCuenta;
        if (currency === "CLP") {
          cc.nac ??= (async () => {
            const rows: CardRow[] = [];
            for (const f of selectBillingPeriods(dates.nacional, range)) {
              const raw = await c.facturadoNacional(card, h, f, numeroCuenta);
              await ctx.capture.save(
                `facturado-nacional-${card.last4}-${f}`,
                scrubForCapture(raw),
              );
              const n = normalizeBilledNacional(raw);
              rows.push(...n.rows);
            }
            return rows;
          })();
          billed = await cc.nac;
        } else {
          cc.int ??= (async () => {
            const rows: CardRow[] = [];
            for (const f of selectBillingPeriods(dates.internacional, range)) {
              const raw = await c.facturadoInternacional(card, h, f, numeroCuenta);
              await ctx.capture.save(
                `facturado-internacional-${card.last4}-${f}`,
                scrubForCapture(raw),
              );
              const n = normalizeBilledInternacional(raw);
              if (n.skippedNoDate > 0) {
                ctx.log.warn(`${n.skippedNoDate} movimientos internacionales sin fecha se omitieron.`);
              }
              rows.push(...n.rows);
            }
            return rows;
          })();
          billed = await cc.int;
        }
      }
    }

    const mine = currency === "CLP" ? unbilled.rows.NAC : unbilled.rows.INT;
    const moves = mergeCardMovements(mine, billed, range);
    ctx.log.info(
      `Tarjeta ****${card.last4} (${currency === "CLP" ? "nacional" : "internacional"}): ${moves.length} movimientos.`,
    );
    return moves;
  }

  async function checkingMovements(
    ctx: ProviderContext,
    c: BchClient,
    h: BchHolder,
    acc: BchCheckingMeta,
    range: DateRange,
  ): Promise<ExternalMovement[]> {
    const last4 = acc.mascara.replace(/\D/g, "").slice(-4);
    const rawConfig = await c.configMovimientos(acc, h);
    await ctx.capture.save("config-movimientos", scrubForCapture(rawConfig));
    const config = parseConfig(rawConfig);
    const maxDays = Math.min(45, config.maximoRangoDias ?? 45);
    let from = range.from;
    if (config.fechaTope) {
      const tope = epochToChileDate(config.fechaTope);
      if (from < tope) {
        ctx.log.warn(`Banco de Chile solo entrega movimientos desde ${tope}; se acota el rango.`);
        from = tope;
      }
    }
    const out = new Map<string, ExternalMovement>();
    if (from <= range.to) {
      for (const w of cartolaWindows({ from, to: range.to }, maxDays)) {
        const pages = await c.cartolaAll(acc, h, w);
        if (w.to === range.to && pages.length > 0) {
          const avail = parseCartolaAvailable(pages[0]);
          if (avail !== null) {
            balanceReports.set(acc.ref, {
              ref: acc.ref,
              report: { kind: "balance", balanceMinor: avail },
            });
            ctx.log.info(`Cuenta corriente ****${last4}: saldo disponible informado.`);
          }
        }
        for (const p of pages) {
          await ctx.capture.save(`cartola-${last4}`, scrubForCapture(p));
          for (const m of normalizeCartola(p, range)) {
            if (!out.has(m.externalId)) out.set(m.externalId, m);
          }
        }
      }
    }
    ctx.log.info(`Cuenta corriente ****${last4}: ${out.size} movimientos.`);
    return [...out.values()];
  }

  return {
    id: "bancochile",
    label: "Banco de Chile",
    usesBrowser: true,
    params: [
      {
        name: "rut",
        flag: "--rut",
        env: "BANCOCHILE_RUT",
        secret: false,
        required: true,
        prompt: "RUT (Banco de Chile)",
        description: "RUT del titular (con o sin puntos y guion)",
      },
      {
        name: "password",
        flag: "--password",
        env: "BANCOCHILE_PASSWORD",
        secret: true,
        required: true,
        prompt: "Clave de internet de Banco de Chile",
        description: "Clave de internet (se pide oculta si falta)",
      },
    ],

    async login(ctx: ProviderContext, creds: Credentials): Promise<void> {
      if (loginAttempted) {
        throw new BankSyncError(
          "provider",
          "El proveedor bancochile ya intentó iniciar sesión en esta corrida.",
        );
      }
      loginAttempted = true;
      const rut = normalizeRut(creds.rut ?? "");
      const transport = await openSession(ctx, rut, creds.password ?? "");
      client = createBchClient({
        transport,
        log: ctx.log,
        pause: () => ctx.humanPause(300, 900),
      });
      const raw = await client.dataInicial();
      const d = parseDataInicial(raw);
      await ctx.capture.save("data-inicial", scrubForCapture(raw));
      nombreCompleto = d.nombreCompleto;
    },

    async listAccounts(ctx: ProviderContext): Promise<ExternalAccount[]> {
      if (!client) {
        throw new BankSyncError("provider", "El proveedor bancochile no inició sesión.");
      }
      const c: BchClient = client;
      const raw = await c.productos();
      const p = parseProducts(raw, nombreCompleto);
      await ctx.capture.save("productos", scrubForCapture(raw));
      products = p;
      holder = p.holder;
      byRef.clear();
      for (const acc of p.checking) byRef.set(acc.ref, { kind: "cc", acc });
      for (const card of p.cards) {
        byRef.set(card.refClp, { kind: "tc", card, currency: "CLP" });
        byRef.set(card.refUsd, { kind: "tc", card, currency: "USD" });
      }
      ctx.log.info(
        `Banco de Chile: ${p.checking.length} cuenta(s) corriente(s) y ${p.cards.length} tarjeta(s).`,
      );
      if (p.ignored.creditLines > 0 || p.ignored.others > 0) {
        ctx.log.info("La línea de crédito y los seguros de Banco de Chile no se sincronizan.");
      }
      return bchAccounts(p);
    },

    async fetchMovements(
      ctx: ProviderContext,
      account: ExternalAccount,
      range: DateRange,
    ): Promise<ExternalMovement[]> {
      const { client: c, holder: h } = ready();
      const entry = byRef.get(account.ref);
      if (!entry) {
        throw new BankSyncError("provider", `Banco de Chile no devolvió la cuenta ${account.ref}.`);
      }
      if (entry.kind === "cc") return checkingMovements(ctx, c, h, entry.acc, range);
      return cardMovements(ctx, c, h, entry.card, entry.currency, range);
    },

    balances(): readonly ProviderBalance[] {
      return [...balanceReports.values()];
    },
  };
}
