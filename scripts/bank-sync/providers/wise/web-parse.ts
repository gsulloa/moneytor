// Lógica pura del modo navegador de Wise (actividades de wise.com). Sin Playwright, sin red, sin disco.
import { createHash } from "node:crypto";
import { z } from "zod";
import { APP_TIME_ZONE, addDays, rangeDays } from "../../../../src/lib/periods.ts";
import { BankSyncError } from "../../core/errors.ts";
import type { DateRange, ExternalAccount } from "../../core/provider.ts";
import { normalizeDescription } from "../../core/text.ts";
import { accountRef, decimalToMinor, minorToDecimal, wiseDate } from "./parse.ts";
import { holderNameMatches } from "./web-details.ts";

const IBAN_RE = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?\b/g;

/** "****" + últimos `keep` caracteres alfanuméricos; si hay ≤ keep → "****". */
function maskTail(value: string, keep = 4): string {
  const alnum = value.replace(/[^a-zA-Z0-9]/g, "");
  if (alnum.length <= keep) return "****";
  return `****${alnum.slice(-keep)}`;
}

export const WISE_WEB_ORIGIN = "https://wise.com";
export const ACTIVITY_PAGE_SIZE = 50;
export type WiseMode = "browser" | "api";

export function parseWiseMode(value: string | undefined): WiseMode {
  const v = (value ?? "").trim().toLowerCase();
  if (v === "") return "browser";
  if (v === "browser" || v === "api") return v;
  throw new BankSyncError("config", `--mode debe ser browser o api (recibido «${value}»).`);
}

// URLs

export function allTransactionsUrl(w: DateRange): string {
  return `${WISE_WEB_ORIGIN}/all-transactions?from=${w.from}&to=${w.to}`;
}

/** Página de actividades de un jar (lista filtrada por balance, #24). */
export function jarActivitiesUrl(balanceId: string): string {
  if (!/^\d+$/.test(balanceId)) throw new BankSyncError("provider", "Id de balance de Wise inválido.");
  return `${WISE_WEB_ORIGIN}/all-transactions?balance=${balanceId}`;
}

/** `balanceIds` del cuerpo de la request de actividades, o null si no trae. */
export function requestBalanceIds(postData: unknown): string[] | null {
  if (!postData || typeof postData !== "object") return null;
  const ids = (postData as { balanceIds?: unknown }).balanceIds;
  if (!Array.isArray(ids)) return null;
  return ids
    .filter((x): x is string | number => typeof x === "string" || typeof x === "number")
    .map((x) => String(x));
}

function matchPath(url: string, re: RegExp): string | null {
  try {
    const u = new URL(url);
    if (u.hostname !== "wise.com") return null;
    return re.exec(u.pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function matchActivitiesUrl(url: string): string | null {
  return matchPath(url, /^\/gateway\/v1\/profiles\/(\d+)\/activities\/list\/?$/);
}

export function matchBalancesUrl(url: string): string | null {
  return matchPath(url, /^\/gateway\/v\d+\/profiles\/(\d+)\/balances\/?$/);
}

export function isLoggedInUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (
      u.hostname === "wise.com" &&
      (u.pathname.startsWith("/home") || u.pathname.startsWith("/all-transactions"))
    );
  } catch {
    return false;
  }
}

// Montos

const HTML_ENTITIES: [RegExp, string][] = [
  [/&nbsp;/g, " "],
  [/&lt;/g, "<"],
  [/&gt;/g, ">"],
  [/&quot;/g, '"'],
  [/&#39;/g, "'"],
  [/&#x27;/g, "'"],
  [/&amp;/g, "&"],
];

export function stripTags(text: string): string {
  let s = text.replace(/<[^>]*>/g, "");
  for (const [re, rep] of HTML_ENTITIES) s = s.replace(re, rep);
  return s
    .replace(/[  ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export type WiseAmount = { minor: bigint; currency: string; sign: "+" | "-" | null };

const AMOUNT_RE = /^([+\-−])?\s*(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d+))?\s+([A-Z]{3})$/;

export function parseWiseAmount(text: string): WiseAmount {
  const clean = stripTags(text);
  const m = AMOUNT_RE.exec(clean);
  if (!m) {
    throw new BankSyncError(
      "provider",
      `Monto de Wise con formato inesperado: «${clean}». Corre con --capture.`,
    );
  }
  const int = m[2].replace(/\./g, "");
  const currency = m[4];
  const minor = decimalToMinor(m[3] ? `${int}.${m[3]}` : int, currency);
  const sign = m[1] === undefined ? null : m[1] === "+" ? "+" : "-";
  return { minor, currency, sign };
}

export function amountText(text: string): string {
  return stripTags(text).replace(/^[+\-−]\s*/, "");
}

// Esquemas

const activitySchema = z.object({
  id: z.string(),
  type: z.string().nullish(),
  resource: z.object({ type: z.string(), id: z.union([z.string(), z.number()]) }).nullish(),
  thumbnail: z.string().nullish(),
  title: z.string().nullish(),
  shortTitle: z.string().nullish(),
  category: z.string().nullish(),
  description: z.string().nullish(),
  primaryAmount: z.string().nullish(),
  secondaryAmount: z.string().nullish(),
  status: z.string().nullish(),
  finishedOn: z.string().nullish(),
  visibleOn: z.string().nullish(),
});
export type WiseActivity = z.infer<typeof activitySchema>;

const balanceSchema = z.looseObject({
  id: z.union([z.number(), z.string()]).nullish(),
  currency: z.string(),
  type: z.string(),
  name: z.string().nullish(),
  amount: z.looseObject({ value: z.number(), currency: z.string() }).nullish(),
});

export function parseActivities(raw: unknown): WiseActivity[] {
  const parsed = z
    .union([z.array(activitySchema), z.object({ activities: z.array(activitySchema) })])
    .safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join(".") || "(raíz)"}: ${i.message}`)
      .join("; ");
    throw new BankSyncError(
      "provider",
      `Respuesta inesperada de Wise (actividades): ${detail}. Corre con --capture.`,
    );
  }
  return Array.isArray(parsed.data) ? parsed.data : parsed.data.activities;
}

export type WebBalance = {
  id: number | string | null;
  currency: string;
  type: "STANDARD" | "SAVINGS";
  name: string | null;
  /** Saldo del balance en unidades menores (#116); null/ausente si la respuesta no lo trae. */
  amountMinor?: bigint | null;
};

function balanceAmountMinor(b: { currency: string; amount?: { value: number; currency: string } | null }): bigint | null {
  if (!b.amount || b.amount.currency !== b.currency) return null;
  try {
    return decimalToMinor(b.amount.value, b.currency);
  } catch {
    return null;
  }
}

export function parseWebBalances(raw: unknown): WebBalance[] | null {
  const parsed = z
    .union([z.array(balanceSchema), z.object({ balances: z.array(balanceSchema) })])
    .safeParse(raw);
  if (!parsed.success) return null;
  const list = Array.isArray(parsed.data) ? parsed.data : parsed.data.balances;
  const seen = new Set<string>();
  const out: WebBalance[] = [];
  for (const b of list) {
    const type = b.type.toUpperCase();
    if ((type !== "STANDARD" && type !== "SAVINGS") || !/^[A-Z]{3}$/.test(b.currency)) continue;
    if (type === "STANDARD") {
      if (seen.has(b.currency)) continue;
      seen.add(b.currency);
    }
    out.push({
      id: b.id ?? null,
      currency: b.currency,
      type,
      name: b.name ?? null,
      amountMinor: balanceAmountMinor(b),
    });
  }
  return out;
}

// Clasificación

export function normText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
}

export function isConversion(a: WiseActivity): boolean {
  return (
    normText(a.resource?.type ?? "").includes("conversion") ||
    normText(a.type ?? "").includes("conversion") ||
    normText(a.description ?? "").startsWith("convert")
  );
}

/** Movimiento interno entre balances propios (p. ej. saldo principal ↔ jar), #19. */
export function isInterbalance(a: WiseActivity): boolean {
  return a.resource?.type === "BALANCE_TRANSACTION" || a.type === "INTERBALANCE";
}

/** Cargo o abono del saldo remunerado (comisión del activo o intereses), #19. */
export function isAccrualCharge(a: WiseActivity): boolean {
  return a.resource?.type === "ACCRUAL_CHARGE" || a.type === "BALANCE_ASSET_FEE";
}

/** El título nombra al emisor del saldo remunerado («Wise Assets Europe»), que no es un jar. */
export function namesWiseAssets(a: WiseActivity): boolean {
  return [a.shortTitle, a.title, a.description].some(
    (t) => !!t && /wise\s+assets/.test(normText(stripTags(t))),
  );
}

/** Prefijo de dirección y texto nombrado del título («A <strong>X</strong>»). */
export function titleTarget(a: WiseActivity): { dir: "to" | "from" | null; name: string } {
  const text = [a.shortTitle, a.title].find((t) => t && t.trim() !== "");
  if (!text) return { dir: null, name: "" };
  const plain = normText(stripTags(text));
  const dir = /^(a|to)\s/.test(plain) ? "to" : /^(de|desde|from)\s/.test(plain) ? "from" : null;
  const strong = /<strong>([\s\S]*?)<\/strong>/i.exec(text);
  const name = strong
    ? stripTags(strong[1])
    : stripTags(text).replace(/^(a|to|de|desde|from)\s+/i, "");
  return { dir, name: name.trim() };
}

/** Dirección de un cargo o abono del saldo remunerado, que no trae signo. */
export function accrualDirection(
  a: WiseActivity,
  sign: "+" | "-" | null,
): "in" | "out" | null {
  if (sign === "+") return "in";
  if (sign === "-") return "out";
  const thumb = normText(a.thumbnail ?? "");
  if (thumb === "icon://in") return "in";
  if (thumb === "icon://out") return "out";
  const type = (a.type ?? "").toUpperCase();
  if (type.includes("FEE") || normText(a.category ?? "") === "bills" || thumb === "icon://receipt") {
    return "out";
  }
  if (type.includes("INTEREST")) return "in";
  return null;
}

/** Campos de una actividad para diagnosticar una clasificación fallida (salida local). */
export function activityFields(a: WiseActivity): string {
  const parts: string[] = [];
  if (a.type) parts.push(`tipo ${a.type}`);
  if (a.resource?.type) parts.push(`recurso ${a.resource.type}`);
  if (a.thumbnail) parts.push(`icono ${a.thumbnail.startsWith("http") ? "url" : a.thumbnail}`);
  const desc = stripTags(a.description ?? "").trim();
  parts.push(desc ? `descripción «${desc}»` : "sin descripción");
  if (a.category) parts.push(`categoría ${a.category}`);
  if (a.primaryAmount) {
    try {
      const sign = parseWiseAmount(a.primaryAmount).sign;
      parts.push(`monto ${sign === "+" ? "con signo +" : sign === "-" ? "con signo -" : "sin signo"}`);
    } catch {
      parts.push("monto ilegible");
    }
  }
  parts.push(a.secondaryAmount ? "con monto secundario" : "sin monto secundario");
  const title = stripTags(a.shortTitle ?? a.title ?? "").trim();
  if (title) parts.push(`título «${title.length > 40 ? `${title.slice(0, 39)}…` : title}»`);
  return parts.join(", ");
}

const OUT_WORDS = new Set(["enviado", "gastado", "pagado", "retirado", "cargado"]);
const IN_WORDS = new Set(["recibido", "anadido", "dinero anadido", "reembolsado", "devuelto"]);

export function activityDirection(
  a: WiseActivity,
  primarySign: "+" | "-" | null,
): "in" | "out" | null {
  if (primarySign === "+") return "in";
  if (primarySign === "-") return "out";
  const thumb = normText(a.thumbnail ?? "");
  if (thumb === "icon://in") return "in";
  if (thumb === "icon://out") return "out";
  const desc = normText(a.description ?? "");
  if (OUT_WORDS.has(desc)) return "out";
  if (IN_WORDS.has(desc)) return "in";
  const rt = a.resource?.type;
  if (rt === "CARD_TRANSACTION") return "out";
  if (rt === "BALANCE_DEPOSIT" || rt === "BALANCE_CASHBACK") return "in";
  if (isConversion(a)) return "out";
  return null;
}

export function activityStatus(
  s: string | null | undefined,
): "posted" | "pending" | "cancelled" | "unknown" {
  switch (s) {
    case "COMPLETED":
      return "posted";
    case "IN_PROGRESS":
    case "UPCOMING":
      return "pending";
    case "CANCELLED":
      return "cancelled";
    default:
      return "unknown";
  }
}

export function activityExternalId(a: WiseActivity): string {
  return a.resource ? `${a.resource.type}:${String(a.resource.id)}` : `activity:${a.id}`;
}

export function counterpartyName(a: WiseActivity): string | null {
  const n = stripTags(a.title ?? "");
  return n === "" ? null : n;
}

export function describeActivity(
  a: WiseActivity,
  direction: "in" | "out",
  primary: WiseAmount,
  secondary: WiseAmount | null,
): string {
  const name = counterpartyName(a);
  const sec =
    a.secondaryAmount && secondary && secondary.currency !== primary.currency
      ? amountText(a.secondaryAmount)
      : null;
  const rt = a.resource?.type;
  let parts: (string | null)[];
  if (isConversion(a)) {
    const src = a.primaryAmount ? amountText(a.primaryAmount) : "";
    const tgt = a.secondaryAmount && secondary ? ` A ${amountText(a.secondaryAmount)}` : "";
    parts = [`CONVERSION WISE ${src}${tgt}`];
  } else if (rt === "TRANSFER") {
    const base = direction === "out" ? "TRANSFERENCIA WISE A" : "TRANSFERENCIA WISE DE";
    parts = [name ? `${base} ${name}` : "TRANSFERENCIA WISE", sec];
  } else if (rt === "CARD_TRANSACTION") {
    const base = name ?? "COMPRA CON TARJETA WISE";
    parts = [direction === "in" ? `DEVOLUCION ${name ?? ""}` : base, sec];
  } else if (rt === "BALANCE_DEPOSIT") {
    parts = [name ? `CARGA DE SALDO WISE DESDE ${name}` : "CARGA DE SALDO WISE"];
  } else {
    parts = [stripTags(a.description ?? ""), name, sec];
  }
  const text = parts.filter((p): p is string => !!p && p.trim() !== "").join(" - ");
  return normalizeDescription(text || `MOVIMIENTO WISE ${rt ?? a.type ?? ""}`);
}

// Ventanas

function firstOfNextMonth(dateIso: string): string {
  const [y, m] = dateIso.split("-").map(Number);
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
}

export function activityWindows(range: DateRange, today: string): DateRange[] {
  const start = addDays(range.from, -1);
  const plusOne = addDays(range.to, 1);
  const end = plusOne < today ? plusOne : today;
  const out: DateRange[] = [];
  let cur = start;
  while (cur <= end) {
    const monthEnd = addDays(firstOfNextMonth(cur), -1);
    const to = monthEnd < end ? monthEnd : end;
    out.push({ from: cur, to });
    cur = addDays(to, 1);
  }
  return out;
}

export function splitWindow(w: DateRange): DateRange[] {
  const days = rangeDays({ start: w.from, end: w.to });
  if (days <= 1) return [];
  const out: DateRange[] = [];
  const step = days > 7 ? 7 : 1;
  let cur = w.from;
  while (cur <= w.to) {
    const last = addDays(cur, step - 1);
    const to = last < w.to ? last : w.to;
    out.push({ from: cur, to });
    cur = addDays(to, 1);
  }
  return out;
}

export async function collectActivities(opts: {
  range: DateRange;
  today: string;
  fetchWindow: (w: DateRange) => Promise<{ activities: WiseActivity[]; pageSize: number }>;
  onWarn: (m: string) => void;
  pause?: () => Promise<void>;
}): Promise<WiseActivity[]> {
  const queue = activityWindows(opts.range, opts.today);
  const out: WiseActivity[] = [];
  let first = true;
  for (let w = queue.shift(); w; w = queue.shift()) {
    if (!first && opts.pause) await opts.pause();
    first = false;
    const { activities, pageSize } = await opts.fetchWindow(w);
    if (activities.length >= pageSize) {
      const parts = splitWindow(w);
      if (parts.length > 0) {
        queue.unshift(...parts);
        opts.onWarn(
          `Wise: la ventana ${w.from}..${w.to} llegó al tope de ${pageSize}; se parte en ventanas más chicas.`,
        );
        continue;
      }
      opts.onWarn(
        `Wise: el día ${w.from} tiene ${activities.length} actividades o más; podrían faltar movimientos de ese día.`,
      );
    }
    out.push(...activities);
  }
  return out;
}

// Cuentas, jars y balances

export type WalletAccount = ExternalAccount & {
  balanceType: "STANDARD" | "SAVINGS";
  balanceId: string | null;
  jarName: string | null;
  /** Saldo informado por el balance (#116); null si no se leyó. */
  amountMinor: bigint | null;
};

function sha1Hex(v: string): string {
  return createHash("sha1").update(v).digest("hex");
}

export function jarSlug(name: string | null, id: number | string | null): string {
  if (name) {
    const slug = name
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24)
      .replace(/-+$/g, "");
    if (slug !== "") return slug;
  }
  if (id !== null && id !== undefined) return `jar-${sha1Hex(String(id)).slice(0, 6)}`;
  return "jar";
}

export function webAccounts(profileId: string, balances: WebBalance[]): WalletAccount[] {
  if (!/^\d+$/.test(profileId)) {
    throw new BankSyncError("provider", "Id de perfil de Wise inválido.");
  }
  const out: WalletAccount[] = [];
  const refs = new Set<string>();
  for (const b of balances) {
    const balanceId = b.id === null ? null : String(b.id);
    if (b.type === "STANDARD") {
      const ref = accountRef(profileId, b.currency);
      if (refs.has(ref)) continue;
      refs.add(ref);
      out.push({
        ref,
        name: `Wise ${b.currency}`,
        kind: "wallet",
        currency: b.currency,
        balanceType: "STANDARD",
        balanceId,
        jarName: null,
        amountMinor: b.amountMinor ?? null,
      });
      continue;
    }
    const base = `${accountRef(profileId, b.currency)}:${jarSlug(b.name, b.id)}`;
    let ref = base;
    for (let n = 2; refs.has(ref); n++) ref = `${base}-${n}`;
    refs.add(ref);
    const jar = b.name?.trim() || null;
    const label = jar
      ? normText(jar).startsWith(normText(b.currency))
        ? `Wise ${jar}`
        : `Wise ${b.currency} ${jar}`
      : `Wise ${b.currency} jar`;
    out.push({
      ref,
      name: label.slice(0, 40),
      kind: "wallet",
      currency: b.currency,
      balanceType: "SAVINGS",
      balanceId,
      jarName: jar,
      amountMinor: b.amountMinor ?? null,
    });
  }
  return out.sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
}

/** Jar nombrado en el título de una actividad (activities/list no trae el id del balance). */
export function namedJar(
  a: WiseActivity,
  accounts: readonly WalletAccount[],
): { jar: WalletAccount; from: boolean } | null {
  const jars = accounts.filter((x) => x.balanceType === "SAVINGS" && x.jarName);
  if (jars.length === 0) return null;
  // La tolerancia con el prefijo de moneda solo aplica a movimientos propios (#19): en
  // otros tipos «Bote» puede ser un destinatario y no debe calzar con «EUR Bote».
  const tolerant = isInterbalance(a) || isAccrualCharge(a);
  for (const text of [a.shortTitle, a.title]) {
    if (!text || text.trim() === "") continue;
    const strong = /<strong>([\s\S]*?)<\/strong>/i.exec(text);
    const inner = normText(strong ? stripTags(strong[1]) : stripTags(text));
    const plain = normText(stripTags(text));
    const from = /^(de|desde|from)\s/.test(plain);
    const bare = plain.replace(/^(a|to|de|desde|from)\s+/, "");
    for (const jar of jars) {
      const name = normText(jar.jarName ?? "");
      const withCur = normText(`${jar.currency} ${jar.jarName}`);
      const cur = normText(jar.currency);
      const stripCur = (v: string) => (v.startsWith(`${cur} `) ? v.slice(cur.length + 1) : null);
      const bareName = stripCur(name);
      if (
        inner === name ||
        inner === withCur ||
        (inner === "" && (bare === name || bare === withCur)) ||
        bare === name ||
        bare === withCur ||
        (tolerant &&
          ((bareName !== null && (inner === bareName || bare === bareName)) ||
            stripCur(inner) === name ||
            stripCur(bare) === name))
      ) {
        return { jar, from };
      }
    }
  }
  return null;
}

export function formatWiseAmount(m: { minor: bigint; currency: string }): string {
  const dec = minorToDecimal(m.minor, m.currency);
  const [int, frac] = dec.split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${m.minor < BigInt(0) ? "-" : ""}${grouped}${frac ? `,${frac}` : ""} ${m.currency}`;
}

// Detalle de actividades

export type DetailTarget = { resourceType: string; resourceId: string; activityId: string };

export function isBalanceDeposit(a: WiseActivity): boolean {
  return (
    a.type === "BALANCE_DEPOSIT" ||
    a.resource?.type === "BALANCE_DEPOSIT" ||
    normText(a.category ?? "") === "money_added" ||
    normText(a.thumbnail ?? "").startsWith("icon://topup")
  );
}

export function isOutgoingTransfer(a: WiseActivity): boolean {
  if (!(a.resource?.type === "TRANSFER" || a.type === "TRANSFER")) return false;
  if (isBalanceDeposit(a)) return false;
  let sign: "+" | "-" | null = null;
  try {
    sign = a.primaryAmount ? parseWiseAmount(a.primaryAmount).sign : null;
  } catch {
    sign = null;
  }
  return activityDirection(a, sign) === "out";
}

export function detailTargets(
  acts: WiseActivity[],
  range: DateRange,
  timeZone: string = APP_TIME_ZONE,
  max = 40,
): { targets: DetailTarget[]; truncated: number } {
  const seen = new Set<string>();
  const targets: DetailTarget[] = [];
  let truncated = 0;
  for (const a of acts) {
    if (activityStatus(a.status) === "cancelled") continue;
    const res = a.resource;
    if (!res || !/^[A-Z_]+$/.test(res.type) || !/^\d+$/.test(String(res.id))) continue;
    const iso = a.finishedOn ?? a.visibleOn;
    if (!iso) continue;
    let date: string;
    try {
      date = wiseDate(iso, timeZone);
    } catch {
      continue;
    }
    if (date < range.from || date > range.to) continue;
    if (!(isOutgoingTransfer(a) || isBalanceDeposit(a))) continue;
    const resourceId = String(res.id);
    if (seen.has(resourceId)) continue;
    seen.add(resourceId);
    if (targets.length >= max) {
      truncated++;
      continue;
    }
    targets.push({ resourceType: res.type, resourceId, activityId: a.id });
  }
  return { targets, truncated };
}

export function detailUrl(t: DetailTarget): string {
  return `${WISE_WEB_ORIGIN}/transactions/activities/by-resource/${t.resourceType}/${t.resourceId}`;
}

/** Reemplaza ids numéricos, uuids y segmentos largos de un path por plantillas. */
function templateSegments(pathname: string): string {
  return pathname
    .split("/")
    .map((seg) => {
      if (/^\d+$/.test(seg)) return "{id}";
      if (/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(seg)) {
        return "{uuid}";
      }
      if (seg.length > 20) return "{id}";
      return seg;
    })
    .join("/");
}

/** Ruta /gateway/* con ids reemplazados (diagnóstico para --capture). */
export function gatewayPathTemplate(url: string): string | null {
  let pathname: string;
  try {
    const u = new URL(url);
    if (u.hostname !== "wise.com") return null;
    pathname = u.pathname;
  } catch {
    return null;
  }
  if (!pathname.startsWith("/gateway/")) return null;
  return templateSegments(pathname);
}

const STATIC_ASSET_RE = /\.(js|css|png|svg|jpg|jpeg|gif|webp|woff|woff2|ico|map)$/i;

/** Plantilla de path de cualquier llamada a wise.com o *.wise.com (diagnóstico por fase); null si no es de Wise o es un asset. */
export function diagPathTemplate(url: string): string | null {
  let host: string;
  let pathname: string;
  try {
    const u = new URL(url);
    host = u.hostname;
    pathname = u.pathname;
  } catch {
    return null;
  }
  if (host !== "wise.com" && !host.endsWith(".wise.com")) return null;
  if (STATIC_ASSET_RE.test(pathname)) return null;
  const path = templateSegments(pathname);
  return host === "wise.com" ? path : `${host}${path}`;
}

/** Monto(s) y tipo de una actividad, sin nombres (para listarla en el resumen). */
export function activitySummary(a: WiseActivity): string {
  const p = a.primaryAmount ? amountText(a.primaryAmount) : "sin monto";
  const s = a.secondaryAmount ? ` (${amountText(a.secondaryAmount)})` : "";
  return `${p}${s} · ${a.resource?.type ?? a.type ?? "ACTIVIDAD"}`;
}

const JAR_DEPOSIT_RE = /^(?:a|to)\s+<strong>(.+?)<\/strong>\s*$/i;
const JAR_CONVERSION_RE = /^(?:a|to|de|desde|from)\s+<strong>(.+?)<\/strong>\s*$/i;

/** Jars deducidos desde `shortTitle` de depósitos, conversiones y movimientos internos («A <strong>EUR Bote</strong>»). */
export function discoverJars(
  acts: WiseActivity[],
  opts: { holderNames?: readonly string[] } = {},
): WebBalance[] {
  const holderNames = opts.holderNames ?? [];
  const seen = new Set<string>();
  const out: WebBalance[] = [];
  for (const a of acts) {
    const raw = a.shortTitle ?? "";
    const re = isBalanceDeposit(a)
      ? JAR_DEPOSIT_RE
      : isConversion(a) || isInterbalance(a)
        ? JAR_CONVERSION_RE
        : null;
    if (!re) continue;
    const m = re.exec(raw.trim());
    if (!m) continue;
    const name = stripTags(m[1]).trim();
    if (name === "" || /^[A-Z]{3}$/.test(name) || /^[A-Z]{3}\s+(?:a|to)\s+[A-Z]{3}$/i.test(name)) continue;
    if (holderNames.some((h) => holderNameMatches(h, name))) continue;
    const key = normText(name);
    if (seen.has(key)) continue;
    const curs: string[] = [];
    for (const t of [a.primaryAmount, a.secondaryAmount]) {
      if (!t) continue;
      try {
        curs.push(parseWiseAmount(t).currency);
      } catch {
        // ignorar montos ilegibles
      }
    }
    const prefix = /^([A-Z]{3})\b/.exec(name)?.[1];
    const currency = prefix && curs.slice(0, 2).includes(prefix) ? prefix : curs[0];
    if (!currency) continue;
    seen.add(key);
    out.push({ id: null, currency, type: "SAVINGS", name });
  }
  return out;
}

// Capturas

const DROP_KEYS = new Set(
  [
    "note",
    "attachments",
    "avatar",
    "contactDetails",
    "bankDetails",
    "address",
    "bankAddress",
    "originator",
    "ultimateBeneficiary",
    "confirmations",
    "commonFieldMap",
    "hash",
    "dateOfBirth",
  ].map((k) => k.toLowerCase()),
);
const PERSON_KEYS = new Set(
  [
    "name",
    "fullName",
    "givenName",
    "familyName",
    "middleName",
    "middleNames",
    "patronymicName",
    "accountHolderName",
    "holderName",
    "recipientName",
    "senderName",
    "nickname",
    "contactName",
    "firstName",
    "lastName",
    "businessName",
    "email",
  ].map((k) => k.toLowerCase()),
);
const ACCOUNT_KEYS = new Set(
  [
    "iban",
    "accountNumber",
    "sortCode",
    "routingNumber",
    "abartn",
    "bsbCode",
    "clabe",
    "cardNumber",
    "pan",
  ].map((k) => k.toLowerCase()),
);
const BIC_KEYS = new Set(["bic", "swift", "swiftCode", "bicSwift", "bankCode"].map((k) => k.toLowerCase()));

function maskHtmlNames(value: string, keep: ReadonlySet<string>): string {
  if (/<strong>/i.test(value)) {
    return value.replace(/<strong>([\s\S]*?)<\/strong>/gi, (m, inner: string) =>
      keep.has(normText(stripTags(inner))) ? m : "<strong>[contraparte]</strong>",
    );
  }
  if (value.trim() === "" || keep.has(normText(stripTags(value)))) return value;
  return "[contraparte]";
}

export function scrubWebCapture(
  value: unknown,
  opts: { keepNames?: readonly string[] } = {},
): unknown {
  const keep = new Set((opts.keepNames ?? []).map((n) => normText(n)));
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v === "string") return v.replace(IBAN_RE, (m) => maskTail(m));
    if (!v || typeof v !== "object") return v;
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) {
      const key = k.toLowerCase();
      if (DROP_KEYS.has(key)) continue;
      if ((key === "title" || key === "shortTitle".toLowerCase()) && typeof val === "string") {
        out[k] = maskHtmlNames(val, keep);
      } else if (key === "displayfields" && Array.isArray(val)) {
        out[k] = val.map((f) =>
          f && typeof f === "object" ? { ...(f as object), value: "[redactado]" } : f,
        );
      } else if (PERSON_KEYS.has(key)) {
        if (val === null || val === undefined) out[k] = val;
        else if (key === "name" && typeof val === "string" && keep.has(normText(val))) out[k] = val;
        else out[k] = "[redactado]";
      } else if (ACCOUNT_KEYS.has(key)) {
        out[k] = val === null || val === undefined ? val : maskTail(String(val));
      } else if (BIC_KEYS.has(key)) {
        out[k] = val === null || val === undefined ? val : "[bic]";
      } else {
        out[k] = walk(val);
      }
    }
    return out;
  };
  return walk(value);
}

/** `base` más las actividades de `extra` cuyo id y clave externa no están ya en `base` (#24). */
export function mergeActivities(base: WiseActivity[], extra: WiseActivity[]): WiseActivity[] {
  const ids = new Set(base.map((a) => a.id));
  const keys = new Set(base.map((a) => activityExternalId(a)));
  const out = [...base];
  for (const a of extra) {
    const key = activityExternalId(a);
    if (ids.has(a.id) || keys.has(key)) continue;
    ids.add(a.id);
    keys.add(key);
    out.push(a);
  }
  return out;
}

/** Clave `activityExternalId` → jar, solo para claves presentes en la lista de exactamente un jar (#24). */
export function jarMembership(
  lists: { jar: WalletAccount; activities: WiseActivity[] }[],
): Map<string, WalletAccount> {
  const found = new Map<string, WalletAccount[]>();
  for (const l of lists) {
    const keys = new Set<string>();
    for (const a of l.activities) if (a.resource) keys.add(activityExternalId(a));
    for (const k of keys) found.set(k, [...(found.get(k) ?? []), l.jar]);
  }
  const out = new Map<string, WalletAccount>();
  for (const [k, jars] of found) {
    const first = jars[0];
    if (jars.length === 1 && first) out.set(k, first);
  }
  return out;
}
