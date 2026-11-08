// Lógica pura del modo navegador de Wise (actividades de wise.com). Sin Playwright, sin red, sin disco.
import { z } from "zod";
import { APP_TIME_ZONE, addDays, rangeDays } from "../../../../src/lib/periods.ts";
import { BankSyncError } from "../../core/errors.ts";
import type { DateRange, ExternalAccount, ExternalMovement } from "../../core/provider.ts";
import { normalizeDescription } from "../../core/text.ts";
import { accountRef, decimalToMinor, wiseDate } from "./parse.ts";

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
  return matchPath(url, /^\/gateway\/v4\/profiles\/(\d+)\/balances\/?$/);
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

function amountText(text: string): string {
  return stripTags(text).replace(/^[+\-−]\s*/, "");
}

// Esquemas

const activitySchema = z.object({
  id: z.string(),
  type: z.string().nullish(),
  resource: z.object({ type: z.string(), id: z.union([z.string(), z.number()]) }).nullish(),
  thumbnail: z.string().nullish(),
  title: z.string().nullish(),
  description: z.string().nullish(),
  primaryAmount: z.string().nullish(),
  secondaryAmount: z.string().nullish(),
  status: z.string().nullish(),
  finishedOn: z.string().nullish(),
  visibleOn: z.string().nullish(),
});
export type WiseActivity = z.infer<typeof activitySchema>;

const balanceSchema = z.object({
  id: z.number().int(),
  currency: z.string(),
  type: z.string(),
  name: z.string().nullish(),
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

export function parseWebBalances(raw: unknown): { currency: string }[] | null {
  const parsed = z.array(balanceSchema).safeParse(raw);
  if (!parsed.success) return null;
  const seen = new Set<string>();
  const out: { currency: string }[] = [];
  for (const b of parsed.data) {
    if (b.type.toUpperCase() !== "STANDARD" || seen.has(b.currency)) continue;
    seen.add(b.currency);
    out.push({ currency: b.currency });
  }
  return out;
}

// Clasificación

function norm(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
}

export function isConversion(a: WiseActivity): boolean {
  return (
    norm(a.resource?.type ?? "").includes("conversion") ||
    norm(a.type ?? "").includes("conversion") ||
    norm(a.description ?? "").startsWith("convert")
  );
}

const OUT_WORDS = new Set(["enviado", "gastado", "pagado", "retirado", "cargado"]);
const IN_WORDS = new Set(["recibido", "anadido", "dinero anadido", "reembolsado", "devuelto"]);

export function activityDirection(
  a: WiseActivity,
  primarySign: "+" | "-" | null,
): "in" | "out" | null {
  if (primarySign === "+") return "in";
  if (primarySign === "-") return "out";
  const thumb = norm(a.thumbnail ?? "");
  if (thumb === "icon://in") return "in";
  if (thumb === "icon://out") return "out";
  const desc = norm(a.description ?? "");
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

// Normalizador

export type WebItem = { currency: string; movement: ExternalMovement };

export function normalizeActivities(
  activities: WiseActivity[],
  opts: { range: DateRange; ownCurrencies: ReadonlySet<string>; timeZone?: string },
): { items: WebItem[]; warnings: string[] } {
  const items: WebItem[] = [];
  const seen = new Set<string>();
  const counts = { unknownStatus: 0, noAmount: 0, noDate: 0, noDirection: 0, badSecondary: 0 };

  const push = (item: WebItem) => {
    const key = `${item.currency}|${item.movement.externalId}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push(item);
  };

  for (const a of activities) {
    let status = activityStatus(a.status);
    if (status === "cancelled") continue;
    if (status === "unknown") {
      counts.unknownStatus++;
      status = "pending";
    }
    if (!a.primaryAmount) {
      counts.noAmount++;
      continue;
    }
    const primary = parseWiseAmount(a.primaryAmount);
    if (primary.minor === BigInt(0)) continue;
    const iso = a.finishedOn ?? a.visibleOn;
    if (!iso) {
      counts.noDate++;
      continue;
    }
    const date = wiseDate(iso, opts.timeZone ?? APP_TIME_ZONE);
    if (date < opts.range.from || date > opts.range.to) continue;
    const direction = activityDirection(a, primary.sign);
    if (!direction) {
      counts.noDirection++;
      continue;
    }
    let secondary: WiseAmount | null = null;
    if (a.secondaryAmount) {
      try {
        secondary = parseWiseAmount(a.secondaryAmount);
      } catch {
        counts.badSecondary++;
      }
    }
    const externalId = activityExternalId(a);
    const description = describeActivity(a, direction, primary, secondary);
    const name = counterpartyName(a);
    const movement: ExternalMovement = {
      externalId,
      date,
      amountMinor: primary.minor,
      direction,
      description,
      status,
      raw: a,
    };
    if (name) movement.counterparty = { name };
    push({ currency: primary.currency, movement });

    if (
      isConversion(a) &&
      secondary &&
      secondary.currency !== primary.currency &&
      opts.ownCurrencies.has(secondary.currency) &&
      secondary.minor > BigInt(0)
    ) {
      push({
        currency: secondary.currency,
        movement: {
          externalId,
          date,
          amountMinor: secondary.minor,
          direction: direction === "out" ? "in" : "out",
          description,
          status,
          raw: a,
        },
      });
    }
  }

  const warnings: string[] = [];
  if (counts.unknownStatus > 0) {
    warnings.push(
      `Wise: ${counts.unknownStatus} actividades con estado desconocido se trataron como pendientes.`,
    );
  }
  if (counts.noAmount > 0) {
    warnings.push(`Wise: ${counts.noAmount} actividades sin monto quedaron fuera.`);
  }
  if (counts.noDate > 0) {
    warnings.push(`Wise: ${counts.noDate} actividades sin fecha quedaron fuera.`);
  }
  if (counts.noDirection > 0) {
    warnings.push(
      `Wise: ${counts.noDirection} actividades sin dirección reconocible quedaron fuera. Corre con --capture y comparte la captura.`,
    );
  }
  if (counts.badSecondary > 0) {
    warnings.push(`Wise: ${counts.badSecondary} montos secundarios ilegibles se ignoraron.`);
  }
  return { items, warnings };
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

// Cuentas

export function webAccounts(profileId: string, currencies: string[]): ExternalAccount[] {
  if (!/^\d+$/.test(profileId)) {
    throw new BankSyncError("provider", "Id de perfil de Wise inválido.");
  }
  return [...currencies].sort().map(
    (cur): ExternalAccount => ({
      ref: accountRef(Number(profileId), cur),
      name: `Wise ${cur}`,
      kind: "wallet",
      currency: cur,
    }),
  );
}

// Capturas

const WEB_SCRUB_KEYS = new Set(["note", "attachments", "avatar", "contactDetails", "bankDetails"]);

export function scrubWebCapture(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrubWebCapture);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (WEB_SCRUB_KEYS.has(k)) continue;
      out[k] =
        k === "title" && typeof v === "string" ? "<strong>[contraparte]</strong>" : scrubWebCapture(v);
    }
    return out;
  }
  return value;
}
