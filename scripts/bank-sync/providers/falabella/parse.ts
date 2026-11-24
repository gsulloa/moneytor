// Lógica pura del proveedor Banco Falabella: sin Playwright ni red. Normaliza lo que lee `site.ts`
// del DOM renderizado (el sitio cifra sus APIs, así que no hay JSON que interceptar).
import { createHash } from "node:crypto";
import type { BankBalanceReport } from "../../../../src/lib/balance-reconciliation.ts";
import { addDays } from "../../../../src/lib/periods.ts";
import { isValidIsoDate } from "../../../../src/lib/transactions.ts";
import { BankSyncError } from "../../core/errors.ts";
import type { DateRange, ExternalAccount, ExternalMovement } from "../../core/provider.ts";
import { normalizeDescription } from "../../core/text.ts";
import { FALABELLA } from "./selectors.ts";

export type SelectOption = { value: string; text: string };
export type CcCellRaw = { text: string; sortvalue: string | null };
export type CcRowRaw = CcCellRaw[];
export type CmrTableRaw = { headers: string[]; rows: string[][] };
export type CmrRow = {
  date: string;
  description: string;
  person: string;
  total: string;
  installments: string;
};
export type ProductLink = { account: ExternalAccount };
export type Normalized = { movements: ExternalMovement[]; warnings: string[] };
export type CcSelection = { option: SelectOption; label: string };

const ZERO = BigInt(0);

function sha1(s: string): string {
  return createHash("sha1").update(s, "utf8").digest("hex");
}

/** Reemplaza nbsp por espacio, colapsa espacios y recorta. */
export function cellText(s: string): string {
  return s.replace(/ /g, " ").replace(/\s+/g, " ").trim();
}

export function normalizeRut(input: string): {
  body: string;
  dv: string;
  formatted: string;
  compact: string;
} {
  const fail = () =>
    new BankSyncError(
      "config",
      "RUT inválido en --rut / FALABELLA_RUT (revisa el dígito verificador).",
    );
  const clean = input.replace(/[^0-9kK]/g, "").toUpperCase();
  if (!/^\d{7,8}[\dK]$/.test(clean)) throw fail();
  const body = clean.slice(0, -1);
  const dv = clean.slice(-1);
  let sum = 0;
  let weight = 2;
  for (let i = body.length - 1; i >= 0; i--) {
    sum += Number(body[i]) * weight;
    weight = weight === 7 ? 2 : weight + 1;
  }
  const rest = 11 - (sum % 11);
  const expected = rest === 11 ? "0" : rest === 10 ? "K" : String(rest);
  if (expected !== dv) throw fail();
  return { body, dv, formatted: `${body}-${dv}`, compact: body + dv };
}

/** "" → null. Acepta "$ 9.999", "$9.999", "-$9.999", "$-9.999". Cualquier otra cosa lanza. */
export function parseClpAmount(text: string): { minor: bigint; negative: boolean } | null {
  const s = text.replace(/[\s ]/g, "");
  if (s === "") return null;
  const m = /^(-)?\$(-)?(\d{1,3}(?:\.\d{3})+|\d+)$/.exec(s);
  if (!m) throw new BankSyncError("provider", "Monto no reconocido");
  return { minor: BigInt(m[3].replace(/\./g, "")), negative: Boolean(m[1] || m[2]) };
}

export function parseSortvalueDate(sv: string | null): { date: string; stamp: string } | null {
  if (sv === null || !/^\d{14}$/.test(sv)) return null;
  const date = `${sv.slice(0, 4)}-${sv.slice(4, 6)}-${sv.slice(6, 8)}`;
  return isValidIsoDate(date) ? { date, stamp: sv } : null;
}

export function parseDmy(text: string): string | null {
  const m = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(cellText(text));
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}`;
  return isValidIsoDate(iso) ? iso : null;
}

export function parseInstallments(text: string): { current: number; total: number } | undefined {
  const m = /^(\d{1,2})\/(\d{1,2})$/.exec(cellText(text));
  if (!m) return undefined;
  const current = Number(m[1]);
  const total = Number(m[2]);
  if (total <= 1 || current < 1 || current > total) return undefined;
  return { current, total };
}

/** Defensa: se llama antes de cada clic sobre un link. */
export function assertSafeToClick(text: string): void {
  const t = cellText(text);
  if (FALABELLA.forbiddenClick.some((re) => re.test(t))) {
    throw new BankSyncError("provider", `Acción bloqueada: el script no hace clic en «${t}»`);
  }
}

export type CmrLoadState = {
  host: boolean;
  shadow: boolean;
  lastLabel: boolean;
  invoicedLabel: boolean;
  tables: number;
  text: string;
};
export type CmrLoadVerdict = "tables" | "empty" | "load_failed";
export type CmrLoadStep = "use_tables" | "empty" | "retry_navigation" | "fail";

/** `empty` solo si el componente cargó completo y sin error; ante cualquier duda, `load_failed`. */
export function classifyCmrLoad(s: CmrLoadState | null): CmrLoadVerdict {
  if (s === null) return "load_failed";
  if (s.tables > 0) return "tables";
  if (!s.host || !s.shadow || !s.lastLabel || !s.invoicedLabel) return "load_failed";
  if (FALABELLA.cmr.loadErrorText.test(normalizeDescription(s.text))) return "load_failed";
  return "empty";
}

/** Solo informativo (meta del diagnóstico). */
export function cmrEmptyMessageSeen(text: string): boolean {
  return FALABELLA.cmr.emptyText.test(normalizeDescription(text));
}

/** Cabecera de «Movimientos facturados» (#141). `billedMinor` en pesos (CLP sin decimales); number porque solo se
 *  compara con 0 y va a meta.json (bigint no serializa). null = no se encontró. */
export type CmrInvoicedSummary = { billingDate: string | null; billedMinor: number | null; emptyMessage: boolean };

export function parseCmrInvoicedSummary(text: string): CmrInvoicedSummary {
  const t = normalizeDescription(text);
  const d = FALABELLA.cmr.summaryBillingDate.exec(t);
  const billingDate = d && parseDmy(d[1]) !== null ? d[1] : null;
  const m = FALABELLA.cmr.summaryBilledAmount.exec(t);
  let billedMinor: number | null = null;
  if (m) {
    const n = Number(m[3].replace(/\./g, ""));
    billedMinor = m[1] || m[2] ? -n : n;
    if (billedMinor === 0) billedMinor = 0; // evita -0
  }
  return { billingDate, billedMinor, emptyMessage: cmrEmptyMessageSeen(text) };
}

/** Misma fecha dd/mm/aaaa (compara por ISO para tolerar espacios). */
export function sameDmy(a: string | null, b: string): boolean {
  if (a === null) return false;
  const x = parseDmy(a);
  return x !== null && x === parseDmy(b);
}

export function cmrLoadStep(verdict: CmrLoadVerdict, attempt: number): CmrLoadStep {
  if (verdict === "tables") return "use_tables";
  if (verdict === "empty") return "empty";
  return attempt < 1 ? "retry_navigation" : "fail";
}

export function productFromText(text: string): ProductLink | null {
  const t = cellText(text.replace(/[•·*]/g, " "));
  const cc = FALABELLA.products.cc.exec(t);
  if (cc) {
    const digits = cc[2].replace(/\D/g, "");
    if (digits.length < 4) return null;
    const last4 = digits.slice(-4);
    const type = cc[1].toLowerCase() === "vista" ? "Vista" : "Corriente";
    return {
      account: {
        ref: `falabella:cc:${last4}`,
        name: `Cuenta ${type} Falabella ${last4}`,
        kind: "checking",
        currency: "CLP",
      },
    };
  }
  const cmr = FALABELLA.products.cmr.exec(t);
  if (cmr) {
    const product = cellText(cmr[1]);
    const last4 = cmr[2];
    return {
      account: {
        ref: `falabella:cmr:${last4}`,
        name: product ? `CMR ${product} ${last4}` : `CMR ${last4}`,
        kind: "credit_card",
        currency: "CLP",
      },
    };
  }
  return null;
}

export function parseProductLinks(texts: string[]): ProductLink[] {
  const seen = new Set<string>();
  const out: ProductLink[] = [];
  for (const t of texts) {
    const p = productFromText(t);
    if (!p || seen.has(p.account.ref)) continue;
    seen.add(p.account.ref);
    out.push(p);
  }
  return out;
}

export type HomeBalance = { ref: string; report: BankBalanceReport };

const AMOUNT_ONLY = /^-?\$\s*-?[\d.]+$/;
const AMOUNT_AND_LABEL = /^(-?\$\s*-?[\d.]+)\s+(.+)$/;

function normalizeLabel(s: string): string {
  return cellText(s)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function signedAmount(text: string): bigint | null {
  try {
    const a = parseClpAmount(text);
    if (!a) return null;
    return a.negative ? -a.minor : a.minor;
  } catch {
    return null;
  }
}

/**
 * Saldos que muestra el home (#116): «Saldo contable» de la cuenta y «Cupo utilizado» de la CMR.
 * Recorre el texto visible llevando el producto actual; cualquier otra etiqueta se ignora.
 * Si un producto muestra dos valores distintos, se descarta con un aviso.
 */
export function parseHomeBalances(
  text: string,
  links: readonly ProductLink[],
): { balances: HomeBalance[]; warnings: string[] } {
  const byRef = new Map(links.map((l) => [l.account.ref, l.account]));
  const found = new Map<string, bigint>();
  const conflicted = new Set<string>();
  const warnings: string[] = [];
  let current: ExternalAccount | null = null;
  let lastAmount: bigint | null = null;

  const apply = (label: string, amount: bigint | null) => {
    if (!current || amount === null) return;
    const l = normalizeLabel(label);
    const wants =
      (l === "saldo contable" && current.kind === "checking") ||
      (l === "cupo utilizado" && current.kind === "credit_card");
    if (!wants || conflicted.has(current.ref)) return;
    const prev = found.get(current.ref);
    if (prev !== undefined && prev !== amount) {
      found.delete(current.ref);
      conflicted.add(current.ref);
      warnings.push(
        `Banco Falabella: el home muestra dos saldos distintos para ${current.name}; no se guarda el saldo.`,
      );
      return;
    }
    found.set(current.ref, amount);
  };

  const tokens = text
    .split(/\n|·/)
    .map(cellText)
    .filter(Boolean);
  for (const token of tokens) {
    const product = productFromText(token);
    if (product && byRef.has(product.account.ref)) {
      current = byRef.get(product.account.ref) ?? null;
      lastAmount = null;
      continue;
    }
    const both = AMOUNT_AND_LABEL.exec(token);
    if (both) {
      apply(both[2], signedAmount(both[1]));
      lastAmount = null;
    } else if (AMOUNT_ONLY.test(token)) {
      lastAmount = signedAmount(token);
    } else if (lastAmount !== null) {
      apply(token, lastAmount);
      lastAmount = null;
    }
  }

  const balances: HomeBalance[] = [];
  for (const [ref, amount] of found) {
    const acc = byRef.get(ref);
    if (!acc) continue;
    balances.push(
      acc.kind === "credit_card"
        ? { ref, report: { kind: "card", usedMinor: amount } }
        : { ref, report: { kind: "balance", balanceMinor: amount } },
    );
  }
  return { balances, warnings };
}

export function monthsInRange(range: DateRange): string[] {
  let y = Number(range.from.slice(0, 4));
  let m = Number(range.from.slice(5, 7));
  const endY = Number(range.to.slice(0, 4));
  const endM = Number(range.to.slice(5, 7));
  const out: string[] = [];
  while (y < endY || (y === endY && m <= endM)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

export function pickCcPeriods(
  range: DateRange,
  todayCl: string,
  options: SelectOption[],
): { selections: CcSelection[]; missing: string[] } {
  const selections: CcSelection[] = [];
  const missing: string[] = [];
  for (const ym of monthsInRange(range)) {
    const mmyyyy = `${ym.slice(5, 7)}/${ym.slice(0, 4)}`;
    if (ym === todayCl.slice(0, 7)) {
      const option = options.find(
        (o) => normalizeDescription(o.text) === FALABELLA.cc.currentMonthLabel,
      );
      if (option) selections.push({ option, label: "Mes en curso" });
      else missing.push("Mes en curso");
    } else {
      const option = options.find((o) => o.value === mmyyyy || cellText(o.text) === mmyyyy);
      if (option) selections.push({ option, label: mmyyyy });
      else missing.push(mmyyyy);
    }
  }
  return { selections, missing };
}

const CMR_PAGO_RE = /\bPAGO\s+(DE\s+)?TARJETA\s+CMR\b/;

export function normalizeCcRows(rows: CcRowRaw[], opts: { cmrRefs: string[] }): Normalized {
  const movements: ExternalMovement[] = [];
  const warnings: string[] = [];
  let dataRows = 0;
  for (const cells of rows) {
    if (cells.length < 5) continue;
    if (normalizeDescription(cellText(cells[0].text)) === "FECHA") continue;
    dataRows++;
    let stamp: string;
    let date: string;
    const when = parseSortvalueDate(cells[0].sortvalue);
    if (when) {
      date = when.date;
      stamp = when.stamp;
    } else {
      const d = parseDmy(cells[0].text);
      if (!d) {
        warnings.push("Fila de la cuenta corriente sin fecha válida: se omite");
        continue;
      }
      date = d;
      stamp = d.replace(/-/g, "") + "000000";
    }
    const cargo = cellText(cells[2].text);
    const abono = cellText(cells[3].text);
    if ((cargo === "") === (abono === "")) {
      warnings.push("Fila de la cuenta corriente sin cargo ni abono únicos: se omite");
      continue;
    }
    const direction = cargo ? "out" : "in";
    let minor: bigint;
    try {
      const amt = parseClpAmount(cargo || abono);
      if (!amt) throw new BankSyncError("provider", "Monto no reconocido");
      minor = amt.minor;
    } catch {
      warnings.push("Monto no reconocido en la cuenta corriente: se omite la fila");
      continue;
    }
    if (minor === ZERO) {
      warnings.push("Fila de la cuenta corriente con monto cero: se omite");
      continue;
    }
    const description = normalizeDescription(cells[1].text);
    let saldo: string;
    try {
      const s = parseClpAmount(cells[4].text);
      saldo = s ? (s.negative ? "-" : "") + s.minor.toString() : normalizeDescription(cells[4].text);
    } catch {
      saldo = normalizeDescription(cells[4].text);
    }
    const externalId =
      "cc:" + sha1([stamp, direction, minor.toString(), description, saldo].join("|"));
    const movement: ExternalMovement = {
      externalId,
      date,
      amountMinor: minor,
      direction,
      description,
      status: "posted",
    };
    if (opts.cmrRefs.length === 1 && CMR_PAGO_RE.test(description)) {
      movement.counterparty = { accountRef: opts.cmrRefs[0] };
    }
    movements.push(movement);
  }
  if (dataRows > 0 && movements.length === 0) {
    throw new BankSyncError(
      "provider",
      "La tabla de movimientos de la cuenta corriente cambió de formato. Corre con --headful --capture y comparte la captura.",
    );
  }
  return { movements, warnings };
}

export function classifyCmrTables(tables: CmrTableRaw[]): { pending: CmrRow[]; posted: CmrRow[] } {
  const pending: CmrRow[] = [];
  const posted: CmrRow[] = [];
  const cols = FALABELLA.cmr.columns;
  for (const t of tables) {
    const h = t.headers.map((x) => normalizeDescription(x));
    let target: CmrRow[];
    if (h[0]?.startsWith(FALABELLA.cmr.pendingHeaderPrefix)) target = pending;
    else if (h[0]?.startsWith(FALABELLA.cmr.postedHeaderPrefix)) target = posted;
    else continue;
    const idx = (name: string): number => {
      const i = h.indexOf(name);
      if (i < 0) {
        throw new BankSyncError(
          "provider",
          `La tabla de la CMR cambió de formato (falta «${name}»). Corre con --headful --capture.`,
        );
      }
      return i;
    };
    const iDesc = idx(cols.description);
    const iPerson = idx(cols.person);
    const iTotal = idx(cols.total);
    const iInst = idx(cols.installments);
    for (const row of t.rows) {
      const cells = row.map(cellText);
      if (cells.every((c) => c === "")) continue;
      target.push({
        date: cells[0] ?? "",
        description: cells[iDesc] ?? "",
        person: cells[iPerson] ?? "",
        total: cells[iTotal] ?? "",
        installments: cells[iInst] ?? "",
      });
    }
  }
  return { pending, posted };
}

/** Huella de una tabla de la CMR: encabezados y filas en orden, normalizados con cellText (#118). */
export function cmrTableFingerprint(t: CmrTableRaw): string {
  return JSON.stringify([t.headers.map(cellText), t.rows.map((r) => r.map(cellText))]);
}

/** Huella de una página completa (todas sus tablas visibles, en orden). */
export function cmrPageFingerprint(tables: readonly CmrTableRaw[]): string {
  return JSON.stringify(tables.map(cmrTableFingerprint));
}

/**
 * #118: une las tablas o páginas de UNA lectura de la CMR descartando las idénticas (mismos encabezados y filas, en
 * orden) a una ya aceptada: una página releída daría índices de repetición nuevos y, con ellos, external_id nuevos.
 * Nunca descarta filas sueltas (dos compras iguales el mismo día son reales).
 * En #137 recibe todas las páginas de un estado de cuenta concatenadas; el recorrido ya aborta ante una página
 * repetida, así que esto queda como red de seguridad.
 */
export function mergeCmrPages(pages: readonly CmrTableRaw[]): {
  tables: CmrTableRaw[];
  repeated: number;
} {
  const seen = new Set<string>();
  const tables: CmrTableRaw[] = [];
  let repeated = 0;
  for (const p of pages) {
    const fp = cmrTableFingerprint(p);
    if (seen.has(fp)) {
      repeated++;
      continue;
    }
    seen.add(fp);
    tables.push(p);
  }
  return { tables, repeated };
}

export function normalizeCmrRows(
  rows: CmrRow[],
  opts: { status: "posted" | "pending"; todayCl: string },
): Normalized {
  const movements: ExternalMovement[] = [];
  const warnings: string[] = [];
  const seen = new Map<string, number>();
  for (const row of rows) {
    let date: string;
    if (opts.status === "pending") date = opts.todayCl;
    else {
      const d = parseDmy(row.date);
      if (!d) {
        warnings.push("Fila de la CMR sin fecha válida: se omite");
        continue;
      }
      date = d;
    }
    let amt: { minor: bigint; negative: boolean } | null;
    try {
      amt = parseClpAmount(row.total);
    } catch {
      amt = null;
    }
    if (!amt) {
      warnings.push("Monto no reconocido en la CMR: se omite la fila");
      continue;
    }
    if (amt.minor === ZERO) {
      warnings.push("Fila de la CMR con monto cero: se omite");
      continue;
    }
    const installments = parseInstallments(row.installments);
    const base = normalizeDescription(row.description);
    const person = normalizeDescription(row.person);
    const description = person === "ADICIONAL" ? `${base} (ADICIONAL)` : base;
    const key = [
      date,
      base,
      (amt.negative ? "-" : "") + amt.minor.toString(),
      String(installments?.total ?? 1),
      person,
    ].join("|");
    const idx = seen.get(key) ?? 0;
    seen.set(key, idx + 1);
    const externalId =
      opts.status === "pending"
        ? "cmrp:" + sha1(`P|${key}|${idx}`)
        : "cmr:" + sha1(`${key}|${idx}`);
    const movement: ExternalMovement = {
      externalId,
      date,
      amountMinor: amt.minor,
      direction: amt.negative ? "in" : "out",
      description,
      status: opts.status,
    };
    if (installments) movement.installments = installments;
    movements.push(movement);
  }
  if (rows.length > 0 && movements.length === 0) {
    throw new BankSyncError(
      "provider",
      "La tabla de movimientos de la CMR cambió de formato. Corre con --headful --capture y comparte la captura.",
    );
  }
  return { movements, warnings };
}

/**
 * Fechas de facturación (textos originales, asc.) cuyo periodo se cruza con el rango (D-F10), más SIEMPRE
 * la facturación más reciente: las compras recientes pueden estar solo en el estado de cuenta más nuevo,
 * aunque su fecha de facturación quede fuera del rango pedido.
 */
export function pickBillingDates(texts: string[], range: DateRange): string[] {
  const parsed = texts
    .map((text) => ({ text, iso: parseDmy(text) }))
    .filter((p): p is { text: string; iso: string } => p.iso !== null)
    .sort((a, b) => (a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : 0));
  return parsed
    .filter(
      (p, i) =>
        i === parsed.length - 1 || (p.iso >= range.from && (i === 0 || parsed[i - 1].iso <= range.to)),
    )
    .map((p) => p.text);
}

export type CmrGap = { from: string; to: string };

/**
 * Hueco entre el estado de cuenta más reciente publicado y el primer día de «Últimos movimientos»
 * (ciclo cerrado pero estado de cuenta aún no publicado). Solo si se cruza con el rango pedido.
 * `from` es el fin del estado de cuenta (su fecha de facturación o su fila más nueva, el mayor) y
 * `to` el día anterior al primero de «Últimos movimientos».
 */
export function detectCmrGap(
  ultimosPosted: readonly CmrRow[],
  latest: { billing: string; rows: readonly CmrRow[] } | null,
  range: DateRange,
): CmrGap | null {
  if (!latest) return null;
  const dates = (rows: readonly CmrRow[]) =>
    rows.map((r) => parseDmy(r.date)).filter((d): d is string => d !== null);
  const first = dates(ultimosPosted).sort()[0];
  if (!first) return null;
  const ends = [parseDmy(latest.billing), ...dates(latest.rows)].filter(
    (d): d is string => d !== null,
  );
  if (ends.length === 0) return null;
  const end = ends.sort()[ends.length - 1];
  const to = addDays(first, -1);
  if (end >= to) return null;
  if (end > range.to || to < range.from) return null;
  return { from: end, to };
}

/** Ante ids repetidos conserva el de menor cuota actual (sin cuotas = 1); empate, el primero. */
export function dedupeMovements(list: ExternalMovement[]): ExternalMovement[] {
  const byId = new Map<string, ExternalMovement>();
  for (const m of list) {
    const prev = byId.get(m.externalId);
    if (!prev) {
      byId.set(m.externalId, m);
      continue;
    }
    if ((m.installments?.current ?? 1) < (prev.installments?.current ?? 1)) {
      byId.set(m.externalId, m);
    }
  }
  return Array.from(byId.values());
}

export function filterRange(list: ExternalMovement[], range: DateRange): ExternalMovement[] {
  return list.filter((m) => m.date >= range.from && m.date <= range.to);
}

export function classifyLoginText(
  text: string,
): "blocked" | "auth" | "captcha" | "second_factor" | null {
  const e = FALABELLA.loginErrors;
  if (e.blocked.test(text)) return "blocked";
  if (e.auth.test(text)) return "auth";
  if (e.captcha.test(text)) return "captcha";
  if (e.secondFactor.test(text)) return "second_factor";
  return null;
}

export type PageSummary = { title: string; headings: readonly string[]; text: string };
export type HomeVerdict = "ok" | "antibot" | "maintenance" | "degraded";

/** 403/429, la página de error de Falabella o una página genérica de WAF. Solo detección. */
export function isAntibotBlock(input: {
  status: number | null;
  text: string;
  title?: string;
}): boolean {
  if (input.status === 403 || input.status === 429) return true;
  const e = FALABELLA.loginErrors;
  const title = input.title ?? "";
  return e.antibot.test(input.text) || e.waf.test(input.text) || e.antibot.test(title) || e.waf.test(title);
}

export function isMaintenanceText(text: string): boolean {
  return FALABELLA.loginErrors.maintenance.test(text);
}

/** Mantención solo si el aviso es el contenido principal: título, encabezado visible o página corta. */
export function isMaintenanceNotice(p: PageSummary): boolean {
  if (isMaintenanceText(p.title) || p.headings.some(isMaintenanceText)) return true;
  const compact = p.text.replace(/\s+/g, " ").trim();
  return (
    compact.length > 0 &&
    compact.length <= FALABELLA.home.maintenanceMaxText &&
    isMaintenanceText(compact)
  );
}

export function classifyHomePage(
  input: PageSummary & { status: number | null; loginEntryVisible: boolean },
): HomeVerdict {
  if (input.status === 403 || input.status === 429) return "antibot";
  if (input.loginEntryVisible) return "ok";
  if (isAntibotBlock({ status: input.status, text: input.text, title: input.title })) return "antibot";
  if (input.status !== null && input.status >= 500) return "maintenance";
  if (isMaintenanceNotice(input)) return "maintenance";
  return "degraded";
}
