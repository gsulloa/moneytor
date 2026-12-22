// Balances de Wise leídos del JSON que /home trae renderizado en el servidor (`__NEXT_DATA__`). Lógica pura:
// sin Playwright ni red. Nunca se guarda ni se loguea el contenido; solo se extraen id, moneda, tipo,
// nombre del jar y (si se puede con seguridad) el monto.
import { z } from "zod";
import { displayExponent } from "../../../../src/lib/money.ts";
import { decimalToMinor } from "./parse.ts";
import { stripTags } from "./web-parse.ts";
import type { WebBalance } from "./web-parse.ts";

const text = z.string().nullish();

const itemSchema = z.looseObject({
  urn: text,
  trackingName: text,
  title: text,
  accessibilityLabel: text,
});

const accountSchema = z.looseObject({
  type: z.literal("MULTI_CURRENCY_ACCOUNT"),
  trackingProperties: z.looseObject({ productType: text }).nullish(),
  body: z
    .looseObject({
      title: text,
      items: z.array(z.unknown()).nullish(),
    })
    .nullish(),
});

const SYMBOL_CURRENCY: Record<string, string> = { "€": "EUR", "£": "GBP" };
const NUMBER_RE = /\d{1,3}(?: \d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d{3})*(?:[.,]\d+)?/g;

/**
 * Monto en unidades menores desde un texto formateado según locale («1.234,56 EUR», «€1,234.56»,
 * «1 234,56 €», «-€5.00»). Devuelve null ante cualquier ambigüedad (moneda distinta o ambigua como «$»,
 * varios números, separador único con tres dígitos en monedas con decimales).
 */
export function parseLocalizedAmount(raw: string, currency: string): bigint | null {
  const s = stripTags(raw).replace(/−/g, "-");
  const markers = [...s.matchAll(/[€£$¥₩]|\b[A-Z]{3}\b/g)].map((m) => m[0]);
  if (markers.length === 0) return null;
  // Con código ISO explícito manda el código (el símbolo «$» solo es ambiguo cuando va solo).
  const codes = markers.filter((m) => m.length === 3);
  for (const mk of codes.length > 0 ? codes : markers) {
    const cur = mk.length === 3 ? mk : SYMBOL_CURRENCY[mk];
    if (cur !== currency) return null;
  }
  const nums = s.match(NUMBER_RE);
  if (!nums || nums.length !== 1) return null;
  const token = nums[0].replace(/ /g, "");
  if (s.replace(nums[0], "").match(/\d/)) return null;
  const negative = /-\s*(?:[€£$¥₩]|[A-Z]{3})?\s*\d/.test(s) || /\d\s*(?:[€£$¥₩]|[A-Z]{3})?\s*-/.test(s);
  const exp = displayExponent(currency);

  let intPart: string;
  let frac = "";
  const lastDot = token.lastIndexOf(".");
  const lastComma = token.lastIndexOf(",");
  const hasDot = lastDot >= 0;
  const hasComma = lastComma >= 0;
  const groupsOk = (v: string, sep: string): boolean => {
    const parts = v.split(sep);
    return parts.length > 1 && parts.slice(1).every((p) => p.length === 3);
  };
  if (hasDot && hasComma) {
    const decSep = lastDot > lastComma ? "." : ",";
    const grpSep = decSep === "." ? "," : ".";
    const at = token.lastIndexOf(decSep);
    const head = token.slice(0, at);
    if (head.includes(decSep) || !groupsOk(head, grpSep)) return null;
    intPart = head.split(grpSep).join("");
    frac = token.slice(at + 1);
  } else if (hasDot || hasComma) {
    const sep = hasDot ? "." : ",";
    const count = token.split(sep).length - 1;
    const at = token.lastIndexOf(sep);
    const after = token.length - at - 1;
    if (count > 1) {
      if (!groupsOk(token, sep)) return null;
      intPart = token.split(sep).join("");
    } else if (after === 3) {
      if (exp !== 0) return null; // «1.234»: ¿mil doscientos treinta y cuatro o 1,234?
      intPart = token.split(sep).join("");
    } else {
      intPart = token.slice(0, at);
      frac = token.slice(at + 1);
    }
  } else {
    intPart = token;
  }
  try {
    const minor = decimalToMinor(frac ? `${intPart}.${frac}` : intPart, currency);
    return negative ? -minor : minor;
  } catch {
    return null;
  }
}

function collectAccounts(node: unknown, out: unknown[], depth = 0): void {
  if (depth > 6 || !node || typeof node !== "object") return;
  const o = node as Record<string, unknown>;
  if (o.type === "MULTI_CURRENCY_ACCOUNT") {
    out.push(o);
    return;
  }
  if (Array.isArray(o.components)) for (const c of o.components) collectAccounts(c, out, depth + 1);
}

/**
 * Balances desde `__NEXT_DATA__` de /home (`props.pageProps.launchpadData.components[]`). Devuelve null si
 * la estructura no calza o no hay ninguna cuenta con balances; ignora el placeholder «abrir nuevo».
 */
export function parseLaunchpadBalances(nextData: unknown): WebBalance[] | null {
  const root = z
    .looseObject({
      props: z.looseObject({
        pageProps: z.looseObject({
          launchpadData: z.looseObject({ components: z.array(z.unknown()) }),
        }),
      }),
    })
    .safeParse(nextData);
  if (!root.success) return null;
  const accounts: unknown[] = [];
  for (const c of root.data.props.pageProps.launchpadData.components) collectAccounts(c, accounts);

  const out: WebBalance[] = [];
  const seenStandard = new Set<string>();
  for (const raw of accounts) {
    const acc = accountSchema.safeParse(raw);
    if (!acc.success) continue;
    const product = acc.data.trackingProperties?.productType?.toUpperCase();
    const type = product === "MAIN" ? "STANDARD" : product === "SAVINGS" ? "SAVINGS" : null;
    if (type === null) continue;
    const jarName = type === "SAVINGS" ? acc.data.body?.title?.trim() || null : null;
    for (const rawItem of acc.data.body?.items ?? []) {
      const item = itemSchema.safeParse(rawItem);
      if (!item.success) continue;
      const id = /^urn:wise:balances:(\d+)$/.exec(item.data.urn ?? "")?.[1];
      const currency = /Currencies - ([A-Z]{3})\b/.exec(item.data.trackingName ?? "")?.[1];
      if (!id || !currency) continue;
      if (type === "STANDARD") {
        if (seenStandard.has(currency)) continue;
        seenStandard.add(currency);
      }
      let amountMinor: bigint | null = null;
      for (const t of [item.data.title, item.data.accessibilityLabel]) {
        if (!t) continue;
        amountMinor = parseLocalizedAmount(t, currency);
        if (amountMinor !== null) break;
      }
      out.push({ id, currency, type, name: jarName, amountMinor });
    }
  }
  return out.length > 0 ? out : null;
}

/** Texto del script `__NEXT_DATA__` → JSON, o null si no es JSON válido. */
export function parseNextData(textContent: string | null): unknown {
  if (!textContent) return null;
  try {
    return JSON.parse(textContent) as unknown;
  } catch {
    return null;
  }
}

/** Solo claves y tipos de `launchpadData` (sin valores), para ajustar el parser con --capture. */
export function launchpadShape(nextData: unknown): unknown {
  const maskKey = (k: string): string =>
    /^\d+$/.test(k) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k) ? "<id>" : k;
  const pick = (v: unknown, path: string[]): unknown => {
    let cur = v;
    for (const k of path) {
      if (!cur || typeof cur !== "object") return undefined;
      cur = (cur as Record<string, unknown>)[k];
    }
    return cur;
  };
  const shape = (v: unknown, depth: number): unknown => {
    if (v === null) return "null";
    if (Array.isArray(v)) {
      return depth > 7 ? "array" : { array: v.slice(0, 12).map((x) => shape(x, depth + 1)), length: v.length };
    }
    if (typeof v === "object") {
      if (depth > 7) return "object";
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>).map(([k, x]) => [maskKey(k), shape(x, depth + 1)]),
      );
    }
    return typeof v;
  };
  const lp = pick(nextData, ["props", "pageProps", "launchpadData"]);
  return lp === undefined ? { launchpadData: "missing" } : shape(lp, 0);
}
