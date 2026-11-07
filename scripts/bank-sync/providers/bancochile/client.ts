// Cliente de la API JSON del portal de Banco de Chile sobre un transporte inyectable. Sin Playwright.
import { BankSyncError } from "../../core/errors.ts";
import type { DateRange, Logger } from "../../core/provider.ts";
import {
  BCH_ENDPOINTS,
  bchUrl,
  cartolaBody,
  configMovimientosBody,
  fechasFacturacionBody,
  noFacturadosBody,
  resumenPorFechaBody,
} from "./endpoints.ts";
import type {
  BchCardMeta,
  BchCheckingMeta,
  BchEndpoint,
  BchHolder,
  BchMethod,
} from "./endpoints.ts";
import { MAX_CARTOLA_PAGES, chileMidnightIso, nextCartolaPage } from "./parse.ts";

export type BchResponse = { status: number; text: string };
export type BchTransport = (req: {
  method: BchMethod;
  url: string;
  body?: unknown;
}) => Promise<BchResponse>;

export type BchClient = {
  dataInicial(): Promise<unknown>;
  productos(): Promise<unknown>;
  configMovimientos(acc: BchCheckingMeta, h: BchHolder): Promise<unknown>;
  /** Todas las páginas de una ventana de la cartola. */
  cartolaAll(acc: BchCheckingMeta, h: BchHolder, w: DateRange): Promise<unknown[]>;
  noFacturados(card: BchCardMeta): Promise<unknown>;
  fechasFacturacion(card: BchCardMeta, h: BchHolder): Promise<unknown>;
  facturadoNacional(
    card: BchCardMeta,
    h: BchHolder,
    fecha: string,
    numeroCuenta: string,
  ): Promise<unknown>;
  facturadoInternacional(
    card: BchCardMeta,
    h: BchHolder,
    fecha: string,
    numeroCuenta: string,
  ): Promise<unknown>;
};

export function createBchClient(opts: {
  transport: BchTransport;
  log: Logger;
  pause: () => Promise<void>;
}): BchClient {
  let first = true;

  async function call(e: BchEndpoint, body?: unknown): Promise<unknown> {
    if (!first) await opts.pause();
    first = false;
    opts.log.debug(`Banco de Chile ${e.method} ${e.op}`);
    let res: BchResponse;
    try {
      res = await opts.transport({ method: e.method, url: bchUrl(e), body });
    } catch {
      throw new BankSyncError("provider", `No se pudo consultar Banco de Chile (${e.op}).`);
    }
    if (res.status === 401 || res.status === 403) {
      throw new BankSyncError(
        "auth",
        `Banco de Chile rechazó la sesión (${e.op}). Vuelve a correr el script; si usas --save-session, borra .bank-sync/sessions/bancochile.json.`,
      );
    }
    if (res.status === 429) {
      throw new BankSyncError(
        "blocked",
        "Banco de Chile está limitando las consultas (HTTP 429). Detente y vuelve a intentar más tarde.",
      );
    }
    if (res.status < 200 || res.status >= 300) {
      throw new BankSyncError("provider", `Banco de Chile respondió HTTP ${res.status} en ${e.op}.`);
    }
    if (res.text.trimStart().startsWith("<")) {
      throw new BankSyncError(
        "auth",
        `Banco de Chile devolvió una página en vez de datos en ${e.op}: la sesión expiró o se perdió.`,
      );
    }
    try {
      return JSON.parse(res.text) as unknown;
    } catch {
      throw new BankSyncError("provider", `Respuesta no JSON de Banco de Chile en ${e.op}.`);
    }
  }

  return {
    dataInicial: () => call(BCH_ENDPOINTS.dataInicial),
    productos: () => call(BCH_ENDPOINTS.productos),
    configMovimientos: (acc, h) =>
      call(BCH_ENDPOINTS.configMovimientos, configMovimientosBody(acc, h)),
    async cartolaAll(acc, h, w) {
      const fechaInicio = chileMidnightIso(w.from);
      const fechaFin = chileMidnightIso(w.to);
      const pages: unknown[] = [];
      let desde = 1;
      for (;;) {
        if (pages.length >= MAX_CARTOLA_PAGES) {
          throw new BankSyncError("provider", "Paginación inesperada en la cartola.");
        }
        const raw = await call(
          BCH_ENDPOINTS.cartola,
          cartolaBody(acc, h, { fechaInicio, fechaFin, paginacionDesde: desde }),
        );
        pages.push(raw);
        const next = nextCartolaPage(raw);
        if (next === null) return pages;
        if (next <= desde) {
          throw new BankSyncError("provider", "Paginación inesperada en la cartola.");
        }
        desde = next;
      }
    },
    noFacturados: (card) => call(BCH_ENDPOINTS.noFacturados, noFacturadosBody(card)),
    fechasFacturacion: (card, h) =>
      call(BCH_ENDPOINTS.fechasFacturacion, fechasFacturacionBody(card, h)),
    facturadoNacional: (card, h, fecha, numeroCuenta) =>
      call(BCH_ENDPOINTS.facturadoNacional, resumenPorFechaBody(card, h, fecha, numeroCuenta)),
    facturadoInternacional: (card, h, fecha, numeroCuenta) =>
      call(
        BCH_ENDPOINTS.facturadoInternacional,
        resumenPorFechaBody(card, h, fecha, numeroCuenta),
      ),
  };
}
