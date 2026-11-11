// Normalizadores puros del proveedor Banco de Chile. Sin red, sin disco.
import { createHash } from "node:crypto";
import { z } from "zod";
import { displayExponent } from "../../../../src/lib/money.ts";
import { addDays, todayInTimeZone } from "../../../../src/lib/periods.ts";
import { isValidIsoDate } from "../../../../src/lib/transactions.ts";
import { BankSyncError } from "../../core/errors.ts";
import type { DateRange, ExternalAccount, ExternalMovement } from "../../core/provider.ts";
import { normalizeDescription } from "../../core/text.ts";
import { BCH_HOME_URL_RE } from "./endpoints.ts";
import type { BchCardMeta, BchCheckingMeta, BchHolder } from "./endpoints.ts";

export const BCH_TIME_ZONE = "America/Santiago";
export const CARTOLA_MAX_DAYS = 45;
export const MAX_CARTOLA_PAGES = 50;

const strOrNum = z.union([z.string(), z.number()]);

const dataInicialSchema = z.object({
  nombre: z.string().nullish(),
  apellidoPaterno: z.string().nullish(),
  apellidoMaterno: z.string().nullish(),
  rutApoderado: z.string().nullish(),
  email: z.string().nullish(),
  nombreCompleto: z.string().nullish(),
});

const productoSchema = z.object({
  id: z.string(),
  numero: z.string().nullish(),
  mascara: z.string().nullish(),
  codigo: z.string(),
  codigoMoneda: z.string().nullish(),
  label: z.string().nullish(),
  tipo: z.string().nullish(),
  claseCuenta: z.string().nullish(),
  estado: z.string().nullish(),
  tipoCliente: z.string().nullish(),
});
const productosSchema = z.object({
  rut: z.string().nullish(),
  nombre: z.string().nullish(),
  productos: z.array(productoSchema),
});

const configSchema = z.object({
  maximoRangoDias: z.number().nullish(),
  fechaTope: z.number().nullish(),
});

export function parseConfig(raw: unknown): { maximoRangoDias: number | null; fechaTope: number | null } {
  const c = validate(configSchema, raw, "configuración de cartola");
  return { maximoRangoDias: c.maximoRangoDias ?? null, fechaTope: c.fechaTope ?? null };
}

const cartolaMovSchema = z.object({
  id: z.string().nullish(),
  tipo: z.string(),
  monto: strOrNum,
  saldo: strOrNum.nullish(),
  fecha: z.string().nullish(),
  fechaContable: z.string().nullish(),
  fechaContableMovimiento: z.number().nullish(),
  descripcion: z.string().nullish(),
  detalleGlosa: z.array(z.string()).nullish(),
});
const cartolaSchema = z.object({
  movimientos: z.array(cartolaMovSchema).nullish(),
  pagina: z
    .array(
      z.object({
        masPaginas: z.string().nullish(),
        indiceTermino: strOrNum.nullish(),
      }),
    )
    .nullish(),
});

const noFactMovSchema = z.object({
  origenTransaccion: z.string(),
  fechaTransaccion: z.number().nullish(),
  fechaTransaccionString: z.string().nullish(),
  montoCompra: z.number(),
  glosaTransaccion: z.string().nullish(),
  montoMonedaOrigen: strOrNum.nullish(),
  codigoMonedaOrigen: z.number().nullish(),
  numeroCuotas: strOrNum.nullish(),
  numeroTotalCuotas: strOrNum.nullish(),
  despliegueCuotas: z.string().nullish(),
  nombreTarjetaHabiente: z.string().nullish(),
});
const noFactSchema = z.object({
  tarjetaHabiente: z.string().nullish(),
  fechaFacturacionAnterior: z.number().nullish(),
  listaMovNoFactur: z.array(noFactMovSchema).nullish(),
});

const fechaItem = z.object({ fechaFacturacion: z.string() });
const fechasSchema = z.object({
  numeroCuenta: z.string().nullish(),
  listaNacional: z.array(fechaItem).nullish(),
  listaInternacional: z.array(fechaItem).nullish(),
});

const factRowSchema = z.object({
  fechaTransaccion: z.number().nullish(),
  fechaTransaccionString: z.string().nullish(),
  montoTransaccion: z.number().nullish(),
  montoDolar: z.number().nullish(),
  montoMonedaOrigen: strOrNum.nullish(),
  descripcion: z.string().nullish(),
  cuotas: z.string().nullish(),
  grupo: z.string().nullish(),
  totales: z.boolean().nullish(),
  nombreTitular: z.string().nullish(),
});
const seccionSchema = z
  .object({
    fechaDesde: z.string().nullish(),
    fechaHasta: z.string().nullish(),
    transaccionesTarjetas: z.array(factRowSchema).nullish(),
  })
  .nullish();
const factNacSchema = z.object({
  seccionOperaciones: seccionSchema,
  seccionCargosImpuestosAbonos: seccionSchema,
  seccionComprasEnCuotas: seccionSchema,
  seccionProductosServiciosVoluntarios: seccionSchema,
});
const factIntSchema = z.object({
  seccionPagos: seccionSchema,
  seccionCompras: seccionSchema,
  seccionComisiones: seccionSchema,
});

export type CartolaMov = z.infer<typeof cartolaMovSchema>;
type FactRow = z.infer<typeof factRowSchema>;

function validate<T>(schema: z.ZodType<T>, raw: unknown, what: string): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join(".") || "(raíz)"}: ${i.message}`)
      .join("; ");
    throw new BankSyncError(
      "provider",
      `Respuesta inesperada de Banco de Chile (${what}): ${detail}`,
    );
  }
  return parsed.data;
}

const sha1 = (s: string) => createHash("sha1").update(s).digest("hex");
const collapse = (s: string) => s.replace(/\s+/g, " ").trim();
const ZERO = BigInt(0);

// ---------------------------------------------------------------------------------------------
// RUT
// ---------------------------------------------------------------------------------------------

export function normalizeRut(input: string): string {
  const invalid = () =>
    new BankSyncError("config", "El RUT no es válido (revisa --rut o BANCOCHILE_RUT).");
  const clean = input.replace(/[.\-\s]/g, "").toUpperCase();
  if (!/^\d{7,8}[\dK]$/.test(clean)) throw invalid();
  const body = clean.slice(0, -1);
  const dv = clean.slice(-1);
  let sum = 0;
  let weight = 2;
  for (let i = body.length - 1; i >= 0; i--) {
    sum += Number(body[i]) * weight;
    weight = weight === 7 ? 2 : weight + 1;
  }
  const r = 11 - (sum % 11);
  const expected = r === 11 ? "0" : r === 10 ? "K" : String(r);
  if (dv !== expected) throw invalid();
  return `${body}-${dv}`;
}

export function rutLoginVariants(rut: string): { compact: string; dashed: string } {
  const dashed = normalizeRut(rut);
  return { compact: dashed.replace("-", ""), dashed };
}

// ---------------------------------------------------------------------------------------------
// Fechas
// ---------------------------------------------------------------------------------------------

export function dmyToIso(s: string | null | undefined): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec((s ?? "").trim());
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  return isValidIsoDate(iso) ? iso : null;
}

export function epochToChileDate(ms: number): string {
  return todayInTimeZone(BCH_TIME_ZONE, new Date(ms));
}

/** Instante UTC del inicio del día local en America/Santiago. */
export function chileMidnightIso(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  for (const h of [2, 3, 4, 5, 6]) {
    const t = Date.UTC(y, m - 1, d, h);
    if (todayInTimeZone(BCH_TIME_ZONE, new Date(t)) === date) return new Date(t).toISOString();
  }
  throw new BankSyncError("provider", "No se pudo calcular la medianoche de Chile para una fecha.");
}

/** Tramos consecutivos sin solape de como máximo `maxDays` días calendario. */
export function cartolaWindows(range: DateRange, maxDays = CARTOLA_MAX_DAYS): DateRange[] {
  const max = Math.min(CARTOLA_MAX_DAYS, Math.max(1, Math.floor(maxDays)));
  const out: DateRange[] = [];
  let cur = range.from;
  while (cur <= range.to) {
    const end = addDays(cur, max - 1);
    const to = end < range.to ? end : range.to;
    out.push({ from: cur, to });
    cur = addDays(to, 1);
  }
  return out;
}

export function nextCartolaPage(raw: unknown): number | null {
  const parsed = validate(cartolaSchema, raw, "cartola");
  const p = parsed.pagina?.[0];
  if (!p || p.masPaginas !== "S") return null;
  const n = Number(p.indiceTermino) + 1;
  if (!Number.isInteger(n) || n < 1 || p.indiceTermino == null || p.indiceTermino === "") {
    throw new BankSyncError("provider", "Paginación inesperada en la cartola.");
  }
  return n;
}

// ---------------------------------------------------------------------------------------------
// Cliente y productos
// ---------------------------------------------------------------------------------------------

export function parseDataInicial(raw: unknown): {
  names: string[];
  rut: string | null;
  email: string | null;
  nombreCompleto: string | null;
} {
  const d = validate(dataInicialSchema, raw, "datos del cliente");
  const n = collapse(d.nombre ?? "");
  const p = collapse(d.apellidoPaterno ?? "");
  const m = collapse(d.apellidoMaterno ?? "");
  const full = collapse(d.nombreCompleto ?? "");
  const names = new Set<string>();
  for (const v of [full, collapse(`${n} ${p} ${m}`), collapse(`${p} ${m} ${n}`)]) {
    if (v) names.add(v);
  }
  for (const v of [p, m]) if (v.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, "").length >= 4) names.add(v);
  return {
    names: [...names],
    rut: d.rutApoderado?.trim() || null,
    email: d.email?.trim() || null,
    nombreCompleto: full || null,
  };
}

export type BchProducts = {
  holder: BchHolder;
  pii: string[];
  checking: BchCheckingMeta[];
  cards: BchCardMeta[];
  ignored: { creditLines: number; others: number };
};

const CARD_LABEL_RE = /^(\S+) ([\s\S]*) \*{4}(\d{4}) - ([\s\S]*)$/;

function clientLetter(tipoCliente: string | null | undefined, fallbackWord: string | null): string {
  const t = (tipoCliente ?? fallbackWord ?? "").trim();
  if (!t) return "T";
  if (/^titular/i.test(t)) return "T";
  if (/^adicional/i.test(t)) return "A";
  return t[0].toUpperCase();
}

export function parseProducts(raw: unknown, fallbackName: string | null): BchProducts {
  const r = validate(productosSchema, raw, "productos");
  const holder: BchHolder = {
    nombreCompleto: r.nombre ?? fallbackName ?? "",
    rut: r.rut ?? "",
  };
  const pii: string[] = [];
  if (r.rut) pii.push(r.rut);
  if (r.nombre) pii.push(r.nombre);
  const used = new Map<string, number>();
  const uniqueLast4 = (kind: string, last4: string): string => {
    const key = `${kind}:${last4}`;
    const n = (used.get(key) ?? 0) + 1;
    used.set(key, n);
    return n === 1 ? last4 : `${last4}-${n}`;
  };
  const last4Of = (mascara: string | null | undefined, numero: string | null | undefined) => {
    const a = (mascara ?? "").replace(/\D/g, "");
    if (a.length >= 4) return a.slice(-4);
    return (numero ?? "").replace(/\D/g, "").slice(-4);
  };

  const checking: BchCheckingMeta[] = [];
  const cards: BchCardMeta[] = [];
  const seenNumero = new Set<string>();
  const seenCard = new Set<string>();
  let creditLines = 0;
  let others = 0;
  for (const p of r.productos) {
    if (p.numero) pii.push(p.numero);
    if (p.codigo === "CTD") {
      if (!p.numero || seenNumero.has(p.numero)) continue;
      seenNumero.add(p.numero);
      const l4 = uniqueLast4("cc", last4Of(p.mascara, p.numero));
      checking.push({
        ref: `bancochile:cc:${l4}`,
        numero: p.numero,
        mascara: p.mascara ?? `****${last4Of(p.mascara, p.numero)}`,
        claseCuenta: p.claseCuenta || "CCNMN1",
      });
    } else if (p.codigo === "TNM") {
      if (seenCard.has(p.id)) continue;
      seenCard.add(p.id);
      const label = p.label ?? "";
      const m = CARD_LABEL_RE.exec(label);
      const tipoTarjeta = m ? m[2] : label.trim();
      const nombreTarjeta = m ? m[4] : label;
      const baseLast4 = m ? m[3] : last4Of(p.mascara, p.numero);
      if (m && m[4]) pii.push(m[4]);
      const l4 = uniqueLast4("tc", baseLast4);
      cards.push({
        refClp: `bancochile:tc:${l4}:CLP`,
        refUsd: `bancochile:tc:${l4}:USD`,
        last4: baseLast4,
        idTarjeta: p.id,
        tipoTarjeta,
        mascara: p.mascara ?? `****${baseLast4}`,
        nombreTarjeta,
        tipoCliente: clientLetter(p.tipoCliente, m ? m[1] : null),
        displayName: tipoTarjeta.trim(),
      });
    } else if (p.codigo === "LCD") {
      creditLines++;
    } else {
      others++;
    }
  }
  return { holder, pii, checking, cards, ignored: { creditLines, others } };
}

export function bchAccounts(p: BchProducts): ExternalAccount[] {
  const out: ExternalAccount[] = [];
  for (const c of p.checking) {
    out.push({
      ref: c.ref,
      name: `Banco de Chile Cuenta Corriente ****${c.mascara.replace(/\D/g, "").slice(-4)}`,
      kind: "checking",
      currency: "CLP",
    });
  }
  for (const c of p.cards) {
    out.push({
      ref: c.refClp,
      name: `Banco de Chile ${c.displayName} ****${c.last4} (nacional)`,
      kind: "credit_card",
      currency: "CLP",
    });
    out.push({
      ref: c.refUsd,
      name: `Banco de Chile ${c.displayName} ****${c.last4} (internacional)`,
      kind: "credit_card",
      currency: "USD",
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Dinero
// ---------------------------------------------------------------------------------------------

export function decimalToMinor(value: number | string, currency: string): bigint {
  const s = typeof value === "number" ? String(value) : value.trim();
  if (typeof value === "number" && (!Number.isFinite(value) || /e/i.test(s))) {
    throw new BankSyncError("provider", `Monto de Banco de Chile con formato no soportado: ${s}`);
  }
  const m = /^(-)?(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) throw new BankSyncError("provider", `Monto de Banco de Chile inválido: ${s}`);
  const exp = displayExponent(currency);
  const neg = m[1] === "-";
  let frac = m[3] ?? "";
  if (frac.length > exp) {
    if (!/^0*$/.test(frac.slice(exp))) {
      throw new BankSyncError(
        "provider",
        `El monto ${s} ${currency} tiene más decimales que los ${exp} de la moneda`,
      );
    }
    frac = frac.slice(0, exp);
  }
  const abs = BigInt(m[2] + frac.padEnd(exp, "0"));
  if (abs === ZERO) return ZERO;
  return neg ? -abs : abs;
}

export function currencyFromIsoNumeric(code: number | null | undefined): string | null {
  if (code == null) return null;
  if (code === 152) return "CLP";
  if (code === 840) return "USD";
  if (code === 978) return "EUR";
  return `MON ${code}`;
}

export function parseCuotas(
  s: string | null | undefined,
): { current: number; total: number } | null {
  const m = /^\s*(\d{1,3})\s*\/\s*(\d{1,3})\s*$/.exec(s ?? "");
  if (!m) return null;
  const current = Number(m[1]);
  const total = Number(m[2]);
  if (total <= 1) return null;
  return { current, total };
}

// ---------------------------------------------------------------------------------------------
// Cuenta corriente
// ---------------------------------------------------------------------------------------------

export function checkingExternalId(m: CartolaMov): string {
  const id = (m.id ?? "").trim();
  if (id) return `cc:${id.replace(/^CTD\d+:/, "")}`;
  const h = sha1(
    [m.fechaContable ?? "", m.tipo, String(m.monto), String(m.saldo ?? ""), m.descripcion ?? ""].join("|"),
  );
  return `cc:h:${h.slice(0, 24)}`;
}

export function counterpartyFromGlosa(lines: string[]): string | null {
  for (const l of lines) {
    const m = /^\s*Nombre (Origen|Destino)\s*:\s*(.+)$/i.exec(l);
    if (m) {
      const name = collapse(m[2]);
      return name || null;
    }
  }
  return null;
}

export function normalizeCartola(raw: unknown, range: DateRange): ExternalMovement[] {
  const parsed = validate(cartolaSchema, raw, "cartola");
  const out = new Map<string, ExternalMovement>();
  for (const m of parsed.movimientos ?? []) {
    const montoStr = String(m.monto).trim();
    if (!/^\d+$/.test(montoStr)) {
      throw new BankSyncError("provider", "Monto inválido en la cartola.");
    }
    const amountMinor = BigInt(montoStr);
    if (amountMinor === ZERO) continue;
    const tipo = m.tipo.trim().toLowerCase();
    if (tipo !== "abono" && tipo !== "cargo") {
      throw new BankSyncError(
        "provider",
        `Tipo de movimiento desconocido en la cartola: ${m.tipo}`,
      );
    }
    const direction = tipo === "abono" ? "in" : "out";
    let date = dmyToIso(m.fechaContable);
    if (!date && m.fechaContableMovimiento) date = epochToChileDate(m.fechaContableMovimiento);
    if (!date) {
      const f = /^(\d{4})(\d{2})(\d{2})/.exec((m.fecha ?? "").trim());
      if (f && isValidIsoDate(`${f[1]}-${f[2]}-${f[3]}`)) date = `${f[1]}-${f[2]}-${f[3]}`;
    }
    if (!date) throw new BankSyncError("provider", "Movimiento de la cartola sin fecha.");
    if (date < range.from || date > range.to) continue;
    const name = counterpartyFromGlosa(m.detalleGlosa ?? []);
    const desc = normalizeDescription(m.descripcion?.trim() || "MOVIMIENTO CUENTA CORRIENTE");
    const description =
      name && !desc.includes(normalizeDescription(name))
        ? normalizeDescription(`${desc} - ${name}`)
        : desc;
    const externalId = checkingExternalId(m);
    if (out.has(externalId)) continue;
    out.set(externalId, {
      externalId,
      date,
      amountMinor,
      direction,
      description,
      status: "posted",
      ...(name ? { counterparty: { name } } : {}),
    });
  }
  return [...out.values()];
}

// ---------------------------------------------------------------------------------------------
// Tarjetas
// ---------------------------------------------------------------------------------------------

export type CardRow = {
  origen: "NAC" | "INT";
  date: string;
  direction: "in" | "out";
  amountMinor: bigint;
  cuotasTotal: number;
  glosa: string;
  movement: Omit<ExternalMovement, "externalId">;
};

export function cardHashKey(
  r: Pick<CardRow, "origen" | "date" | "direction" | "amountMinor" | "cuotasTotal">,
): string {
  const cuotas = r.cuotasTotal <= 1 ? 1 : r.cuotasTotal;
  return `${r.origen}|${r.date}|${r.direction}|${r.amountMinor.toString()}|${cuotas}`;
}

export function assignCardExternalIds(rows: CardRow[]): ExternalMovement[] {
  const groups = new Map<string, number[]>();
  rows.forEach((r, i) => {
    const key = cardHashKey(r);
    const g = groups.get(key);
    if (g) g.push(i);
    else groups.set(key, [i]);
  });
  const ids: string[] = new Array(rows.length);
  for (const [key, idxs] of groups) {
    const norm = (i: number) => normalizeDescription(rows[i].glosa).replace(/[*\s]+/g, " ");
    const sorted = [...idxs].sort((a, b) => {
      const na = norm(a);
      const nb = norm(b);
      return na < nb ? -1 : na > nb ? 1 : a - b;
    });
    const base = `tc:${sha1(key).slice(0, 24)}`;
    sorted.forEach((idx, i) => {
      ids[idx] = i > 0 ? `${base}:${i + 1}` : base;
    });
  }
  return rows.map((r, i) => ({ externalId: ids[i], ...r.movement }));
}

function distinctNames(values: (string | null | undefined)[]): string[] {
  return [...new Set(values.map((v) => collapse(v ?? "")).filter(Boolean))];
}

export function normalizeUnbilled(raw: unknown): {
  fechaFacturacionAnterior: string | null;
  holderNames: string[];
  rows: { NAC: CardRow[]; INT: CardRow[] };
} {
  const r = validate(noFactSchema, raw, "no facturados");
  const rows: { NAC: CardRow[]; INT: CardRow[] } = { NAC: [], INT: [] };
  for (const m of r.listaMovNoFactur ?? []) {
    const origen = m.origenTransaccion.trim().toUpperCase();
    if (origen !== "NAC" && origen !== "INT") continue;
    const currency = origen === "NAC" ? "CLP" : "USD";
    const signed = decimalToMinor(m.montoCompra, currency);
    if (signed === ZERO) continue;
    const direction = signed < ZERO ? "in" : "out";
    const amountMinor = signed < ZERO ? -signed : signed;
    const date =
      dmyToIso(m.fechaTransaccionString) ??
      (m.fechaTransaccion != null ? epochToChileDate(m.fechaTransaccion) : null);
    if (!date) throw new BankSyncError("provider", "Movimiento no facturado sin fecha.");
    const total = Number(m.numeroTotalCuotas) || 0;
    const current = Number(m.numeroCuotas) || 0;
    const installments = total > 1 ? { current: Math.max(1, current), total } : undefined;
    const glosa = m.glosaTransaccion?.trim() || "COMPRA TARJETA";
    const srcCurrency = currencyFromIsoNumeric(m.codigoMonedaOrigen);
    const suffix =
      srcCurrency && srcCurrency !== currency && m.montoMonedaOrigen != null
        ? ` - ${srcCurrency} ${String(m.montoMonedaOrigen).trim()}`
        : "";
    rows[origen].push({
      origen,
      date,
      direction,
      amountMinor,
      cuotasTotal: total,
      glosa,
      movement: {
        date,
        amountMinor,
        direction,
        description: normalizeDescription(`${glosa}${suffix}`),
        status: "posted",
        ...(installments ? { installments } : {}),
      },
    });
  }
  return {
    fechaFacturacionAnterior:
      r.fechaFacturacionAnterior != null ? epochToChileDate(r.fechaFacturacionAnterior) : null,
    holderNames: distinctNames([
      r.tarjetaHabiente,
      ...(r.listaMovNoFactur ?? []).map((m) => m.nombreTarjetaHabiente),
    ]),
    rows,
  };
}

export function parseBillingDates(raw: unknown): {
  numeroCuenta: string | null;
  nacional: string[];
  internacional: string[];
} {
  const r = validate(fechasSchema, raw, "fechas de facturación");
  return {
    numeroCuenta: r.numeroCuenta?.trim() || null,
    nacional: (r.listaNacional ?? []).map((x) => x.fechaFacturacion),
    internacional: (r.listaInternacional ?? []).map((x) => x.fechaFacturacion),
  };
}

/** D-8: periodos facturados F con F >= range.from y fecha de facturación anterior < range.to. */
export function selectBillingPeriods(dates: string[], range: DateRange): string[] {
  const sorted = [...new Set(dates.filter(isValidIsoDate))].sort();
  const out: string[] = [];
  sorted.forEach((f, i) => {
    const prev = i > 0 ? sorted[i - 1] : addDays(f, -31);
    if (f >= range.from && prev < range.to) out.push(f);
  });
  return out;
}

function rowDate(row: FactRow): string | null {
  return (
    dmyToIso(row.fechaTransaccionString) ??
    (row.fechaTransaccion != null ? epochToChileDate(row.fechaTransaccion) : null)
  );
}

const CREDIT_RE = /\b(ABONO|DEVOLUCION|REVERSO|NOTA DE CREDITO|ANULACION)\b/;

export function normalizeBilledNacional(raw: unknown): { rows: CardRow[]; holderNames: string[] } {
  const r = validate(factNacSchema, raw, "estado de cuenta nacional");
  const rows: CardRow[] = [];
  const names: (string | null | undefined)[] = [];
  const sections = [
    r.seccionOperaciones,
    r.seccionCargosImpuestosAbonos,
    r.seccionComprasEnCuotas,
    r.seccionProductosServiciosVoluntarios,
  ];
  for (const sec of sections) {
    for (const t of sec?.transaccionesTarjetas ?? []) {
      names.push(t.nombreTitular);
      if (t.totales === true || t.montoTransaccion == null) continue;
      const date = rowDate(t);
      if (!date) continue;
      if (!Number.isSafeInteger(Math.abs(t.montoTransaccion))) {
        throw new BankSyncError("provider", "Monto inválido en el estado de cuenta nacional.");
      }
      const amountMinor = BigInt(Math.abs(t.montoTransaccion));
      if (amountMinor === ZERO) continue;
      const grupo = (t.grupo ?? "").trim().toLowerCase();
      const glosa = t.descripcion?.trim() || "COMPRA TARJETA";
      let direction: "in" | "out";
      let installments: { current: number; total: number } | undefined;
      if (grupo === "pagos") {
        direction = "in";
      } else if (grupo === "cuotas") {
        direction = "out";
        const c = parseCuotas(t.cuotas);
        if (!c || c.current < 2) continue; // D-7: cuota 1 / sin cuotas → descartar
        installments = c;
      } else if (grupo === "generico") {
        direction = CREDIT_RE.test(normalizeDescription(glosa)) ? "in" : "out";
      } else {
        direction = "out";
      }
      if (grupo !== "cuotas") installments = parseCuotas(t.cuotas) ?? undefined;
      rows.push({
        origen: "NAC",
        date,
        direction,
        amountMinor,
        cuotasTotal: installments?.total ?? 1,
        glosa,
        movement: {
          date,
          amountMinor,
          direction,
          description: normalizeDescription(glosa),
          status: "posted",
          ...(installments ? { installments } : {}),
        },
      });
    }
  }
  return { rows, holderNames: distinctNames(names) };
}

export function normalizeBilledInternacional(raw: unknown): {
  rows: CardRow[];
  holderNames: string[];
  skippedNoDate: number;
} {
  const r = validate(factIntSchema, raw, "estado de cuenta internacional");
  const rows: CardRow[] = [];
  const names: (string | null | undefined)[] = [];
  let skippedNoDate = 0;
  for (const sec of [r.seccionPagos, r.seccionCompras, r.seccionComisiones]) {
    for (const t of sec?.transaccionesTarjetas ?? []) {
      names.push(t.nombreTitular);
      const grupo = (t.grupo ?? "").trim();
      if (t.totales === true || /^total/i.test(grupo) || t.montoDolar == null) continue;
      const date = rowDate(t);
      if (!date) {
        skippedNoDate++;
        continue;
      }
      const signed = decimalToMinor(t.montoDolar, "USD");
      if (signed === ZERO) continue;
      const direction = signed < ZERO || grupo.toLowerCase() === "pagos" ? "in" : "out";
      const amountMinor = signed < ZERO ? -signed : signed;
      const glosa = t.descripcion?.trim() || "COMPRA TARJETA";
      const orig = t.montoMonedaOrigen;
      const differs =
        orig != null && String(orig).trim() !== "" && Number(orig) !== t.montoDolar;
      const suffix = differs ? ` - ORIGEN ${String(orig).trim()}` : "";
      rows.push({
        origen: "INT",
        date,
        direction,
        amountMinor,
        cuotasTotal: 1,
        glosa,
        movement: {
          date,
          amountMinor,
          direction,
          description: normalizeDescription(`${glosa}${suffix}`),
          status: "posted",
        },
      });
    }
  }
  return { rows, holderNames: distinctNames(names), skippedNoDate };
}

/** El facturado gana sobre el no facturado cuando comparten externalId. */
export function mergeCardMovements(
  unbilled: CardRow[],
  billed: CardRow[],
  range: DateRange,
): ExternalMovement[] {
  const map = new Map<string, ExternalMovement>();
  for (const m of assignCardExternalIds(unbilled)) map.set(m.externalId, m);
  for (const m of assignCardExternalIds(billed)) map.set(m.externalId, m);
  return [...map.values()]
    .filter((m) => m.date >= range.from && m.date <= range.to)
    .sort((a, b) =>
      a.date !== b.date
        ? a.date < b.date
          ? -1
          : 1
        : a.externalId < b.externalId
          ? -1
          : a.externalId > b.externalId
            ? 1
            : 0,
    );
}

// ---------------------------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------------------------

export type LoginPageState =
  | "home"
  | "login_form"
  | "auth"
  | "blocked"
  | "second_factor"
  | "captcha"
  | "antibot"
  | "maintenance"
  | "unknown";

const INCAPSULA_URL_RE = /_Incapsula_Resource/i;
const CAPTCHA_URL_RE = /captcha/i; // cubre recaptcha y hcaptcha
const CAPTCHA_TEXT_RE =
  /captcha|no soy un robot|i'?m not a robot|additional security check|verifica que eres humano/i;
const INCAPSULA_TEXT_RE = /request unsuccessful|incapsula/i;

/**
 * Captcha resoluble por un humano vs. bloqueo del WAF (Incapsula/Imperva). Heurístico: ajustar
 * con la primera captura real. Un captcha gana sobre el bloqueo (el humano puede resolverlo).
 */
export function classifyChallenge(s: {
  text: string; // body de la página + body de los frames de Incapsula
  frameUrls: string[]; // URLs de todos los frames (incluye anidados)
  hasCaptcha: boolean; // iframe de captcha visible en la página principal
}): "captcha" | "antibot" | null {
  if (
    s.hasCaptcha ||
    s.frameUrls.some((u) => !INCAPSULA_URL_RE.test(u) && CAPTCHA_URL_RE.test(u)) ||
    CAPTCHA_TEXT_RE.test(s.text)
  ) {
    return "captcha";
  }
  if (s.frameUrls.some((u) => INCAPSULA_URL_RE.test(u)) || INCAPSULA_TEXT_RE.test(s.text)) {
    return "antibot";
  }
  return null;
}

/** Heurístico: los textos reales se ajustan tras la primera corrida. */
export function classifyLoginPage(s: {
  url: string;
  text: string;
  hasRutInput: boolean;
  hasCaptcha: boolean;
  frameUrls: string[];
}): LoginPageState {
  if (BCH_HOME_URL_RE.test(s.url)) return "home";
  const t = s.text;
  const challenge = classifyChallenge({ text: t, frameUrls: s.frameUrls, hasCaptcha: s.hasCaptcha });
  if (challenge) return challenge;
  if (/clave.{0,40}bloquead|bloqueo de (tu |su )?clave/i.test(t)) return "blocked";
  if (
    /(rut|clave|contrase[nñ]a).{0,60}(incorrect|inv[aá]lid|no coincide|err[oó]ne)|datos ingresados no son (correctos|v[aá]lidos)/i.test(
      t,
    )
  ) {
    return "auth";
  }
  if (
    /mi ?pass|segundo factor|aprueba.{0,40}(app|celular|dispositivo)|autoriza.{0,40}(app|celular|dispositivo)|digipass/i.test(
      t,
    )
  ) {
    return "second_factor";
  }
  if (/mantenci[oó]n|servicio no disponible|fuera de servicio|intermitencia/i.test(t)) {
    return "maintenance";
  }
  return s.hasRutInput ? "login_form" : "unknown";
}

export function bchCaptchaHeadlessError(): BankSyncError {
  return new BankSyncError(
    "captcha",
    "Banco de Chile pidió un captcha y la corrida es sin ventana. Vuelve a correr con --headful y resuélvelo en el navegador (la agenda ya lo usa por defecto).",
  );
}

export function bchAntibotError(headful: boolean): BankSyncError {
  return new BankSyncError(
    "antibot",
    headful
      ? "Banco de Chile bloqueó el acceso automatizado (Incapsula) incluso con ventana. No se reintenta: prueba más tarde o usa --connect con tu Chrome."
      : "Banco de Chile bloqueó el navegador sin ventana (Incapsula). Corre con --headful (la agenda ya lo usa por defecto).",
  );
}

// ---------------------------------------------------------------------------------------------
// Capturas
// ---------------------------------------------------------------------------------------------

const DROP_KEYS = new Set([
  "infoDataGlosaAdicional",
  "idMovimiento",
  "idComprobante",
  "comprobanteSiebel",
  "ejecutivo",
]);
const MASK_KEYS = new Set([
  "tarjetaHabiente",
  "numeroCuenta",
  "idCuenta",
  "nombreTarjetaHabiente",
  "nombreTitular",
  "nombreCliente",
  "rutCliente",
  "rutApoderado",
  "rut",
  "email",
  "nombre",
  "apellidoPaterno",
  "apellidoMaterno",
  "nombreCompleto",
  "nombreApoderado",
]);
const GLOSA_PII_RE = /^\s*(Nombre|Rut|Cuenta|Email|Correo)[^:]*:/i;

export function scrubForCapture(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrubForCapture);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (DROP_KEYS.has(k)) continue;
      if (MASK_KEYS.has(k) && v != null && typeof v !== "boolean") {
        out[k] = "[redactado]";
      } else if (k === "label" && typeof v === "string" && v.includes(" - ")) {
        out[k] = "[redactado]";
      } else if (k === "numero" && typeof v === "string") {
        out[k] = `****${v.slice(-4)}`;
      } else if (k === "detalleGlosa" && Array.isArray(v)) {
        out[k] = v.map((line) => {
          if (typeof line !== "string") return line;
          const m = GLOSA_PII_RE.exec(line);
          return m ? `${m[0].replace(/:\s*$/, "").trim()}: [redactado]` : line;
        });
      } else {
        out[k] = scrubForCapture(v);
      }
    }
    return out;
  }
  return value;
}
