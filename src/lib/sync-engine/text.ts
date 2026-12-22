// Utilidades de texto puras (glosas, comercios, nombres de cuentas).
import type { ExternalAccount } from "./types.ts";

/** NFD sin diacríticos, MAYÚSCULAS, espacios colapsados, trim. */
export function normalizeDescription(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Largo mínimo del prefijo para considerar iguales dos glosas (notas recortadas). */
export const GLOSA_PREFIX_MIN = 16;

/** Glosa para comparar entre vías: normalizeDescription + todo lo que no sea A-Z/0-9 → un espacio, trim. null → "". */
export function glosaKey(s: string | null | undefined): string {
  return normalizeDescription(s ?? "")
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
}

/** true si ambas claves no están vacías y son iguales, o la más corta tiene ≥ 16 caracteres y la larga empieza por ella. */
export function sameGlosa(a: string | null | undefined, b: string | null | undefined): boolean {
  const ka = glosaKey(a);
  const kb = glosaKey(b);
  if (ka === "" || kb === "") return false;
  if (ka === kb) return true;
  const [short, long] = ka.length <= kb.length ? [ka, kb] : [kb, ka];
  return short.length >= GLOSA_PREFIX_MIN && long.startsWith(short);
}

/**
 * Clave de comercio: descarta los tokens con dígitos y todo carácter que no sea A-Z, Ñ o espacio.
 * null si queda con menos de 3 caracteres.
 */
export function merchantKey(s: string): string | null {
  const tokens = normalizeDescription(s)
    .split(" ")
    .filter((t) => !/\d/.test(t));
  const key = tokens
    .join(" ")
    .replace(/[^A-ZÑ ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return key.length < 3 ? null : key;
}

/** Prefijos de medio de pago, ya normalizados, del más largo al más corto. Solo al inicio. */
export const PAYMENT_PREFIXES: readonly string[] = [
  "TRANSACCION CONTACTLESS EN",
  "TRANSACCION CONTACTLESS",
  "COMPRA CONTACTLESS EN",
  "COMPRA CONTACTLESS",
  "PAGO CON TARJETA EN",
  "COMPRA CON TARJETA EN",
  "COMPRA CON TARJETA",
  "COMPRA INTERNACIONAL",
  "COMPRA NACIONAL",
  "COMPRA DEBITO",
  "COMPRA CREDITO",
  "COMPRA WEB",
  "COMPRA ONLINE",
  "COMPRA REDCOMPRA",
  "COMPRA TARJETA",
  "COMPRA TARJ",
  "COMPRA EN",
  "COMPRAS",
  "COMPRA",
  "PAGO MOVIL EN",
  "PAGO MOVIL",
  "PAGO EN",
  "CARGO POR COMPRA EN",
  "CARGO EN",
  "TRANSACCION EN",
  "REDCOMPRA",
  "POS",
  "EN",
];

/** Procesadores que anteponen «<PROC>*» o «<PROC> *» al comercio. Solo al inicio y con «*». */
export const PROCESSOR_PREFIXES: readonly string[] = [
  "MERCADO PAGO",
  "MERCADOPAGO",
  "MERPAGO",
  "MP",
  "SUMUP",
  "PAYPAL",
  "ZETTLE",
  "IZ",
  "SQ",
  "DLOCAL",
  "PAYU",
  "STRIPE",
  "GOOGLE",
];

/** Ciudades/comunas/países y ruido que se quitan solo al final (pueden ser de varias palabras). */
const TRAILING_NOISE: ReadonlySet<string> = new Set([
  // Chile
  "SANTIAGO", "STGO", "LAS CONDES", "PROVIDENCIA", "NUNOA", "VITACURA", "LO BARNECHEA", "MAIPU",
  "LA FLORIDA", "PUENTE ALTO", "VINA DEL MAR", "VALPARAISO", "CONCEPCION", "ESTACION CENTRAL",
  "SAN MIGUEL", "LA REINA", "PENALOLEN", "HUECHURABA", "QUILICURA", "RECOLETA", "INDEPENDENCIA",
  "MACUL", "SAN BERNARDO", "LA SERENA", "ANTOFAGASTA", "TEMUCO", "RANCAGUA", "TALCA",
  "PUERTO MONTT", "VALDIVIA", "CHILLAN", "IQUIQUE", "ARICA",
  // España
  "MADRID", "BARCELONA", "VALENCIA", "SEVILLA", "MALAGA", "ALICANTE", "BILBAO", "ZARAGOZA",
  "PALMA", "MURCIA", "GRANADA", "CASTELLON",
  // Otras
  "LONDON", "LONDRES", "DUBLIN", "AMSTERDAM", "LUXEMBOURG", "LUXEMBURGO", "NEW YORK",
  "SAN FRANCISCO",
  // País
  "CL", "CHL", "CHILE", "ES", "ESP", "ESPANA", "US", "USA",
  // Forma jurídica
  "SPA", "LTDA", "LIMITADA", "SA", "SL", "SLU", "SAS", "EIRL", "INC", "LLC",
  // Ruido
  "TARJ", "TARJETA", "CARD", "CUOTA", "CUOTAS", "SUC", "SUCURSAL", "REF", "NRO", "NUM", "ID",
]);

const PROCESSOR_RE = new RegExp(`^(?:${PROCESSOR_PREFIXES.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\s*\\*\\s*`);

/**
 * Nombre del comercio: glosa normalizada sin prefijos de medio de pago ni de procesador, sin tokens con
 * dígitos (tarjetas, ids, cuotas, sucursales), sin dominios ni ciudades/país/forma jurídica al final.
 * Idempotente. null si queda con menos de 3 caracteres.
 */
export function merchantName(description: string): string | null {
  let s = normalizeDescription(description)
    .replace(/['´`’]/g, "")
    .replace(/\.(COM|CL|ES|NET|ORG)\b/g, " ")
    .replace(/[^A-Z0-9* ]/g, " ");
  s = s
    .split(/\s+/)
    .filter((t) => t !== "" && !/\d/.test(t) && !/^X{3,}$/.test(t))
    .join(" ");

  for (let i = 0; i < 10; i++) {
    const before = s;
    if (PROCESSOR_RE.test(s)) {
      s = s.replace(PROCESSOR_RE, "");
    } else {
      const p = PAYMENT_PREFIXES.find((x) => s === x || s.startsWith(`${x} `));
      if (p) s = s.slice(p.length).trim();
    }
    s = s.replace(/^[\s*]+/, "");
    if (s === before) break;
  }

  let tokens = s.split(/[\s*]+/).filter(Boolean);
  while (tokens.length > 1) {
    let cut = 0;
    for (const k of [3, 2, 1]) {
      if (tokens.length - k < 1) continue;
      const tail = tokens.slice(-k).join(" ");
      const head = tokens.slice(0, -k).join(" ");
      if ((TRAILING_NOISE.has(tail) || (k === 1 && tail.length === 1)) && head.length >= 3) {
        cut = k;
        break;
      }
    }
    if (cut === 0) break;
    tokens = tokens.slice(0, -cut);
  }
  const key = tokens.join(" ");
  return key.length < 3 ? null : key;
}

export const TRANSFER_HINT_RE =
  /\b(PAGO\s+(DE\s+)?(TARJETA|TC|TDC|CMR|VISA|MASTERCARD)|PAGO\s+RECIBIDO|TRASPASO|TRANSFERENCIA|TRANSF|TEF|WISE|CARGA\s+(DE\s+)?SALDO|ABONO\s+(DE\s+)?PAGO)\b/;

export function hasTransferHint(description: string): boolean {
  return TRANSFER_HINT_RE.test(normalizeDescription(description));
}

const WISE_RE = /\bWISE\b/;

/** ¿La glosa nombra a Wise como palabra? (para sugerir correr Wise antes). */
export function looksLikeWise(description: string): boolean {
  return WISE_RE.test(normalizeDescription(description));
}

/** Tokens de nombre: NFD sin diacríticos, MAYÚSCULAS, solo A-Z/Ñ, tokens de ≥ 2 letras. */
function nameTokenSet(s: string): string[] {
  return normalizeDescription(s)
    .replace(/[^A-ZÑ ]/g, " ")
    .split(" ")
    .filter((t) => t.length >= 2);
}

/** true si los nombres coinciden: mismos tokens, o el más corto (≥ 2 tokens) está contenido en el otro. */
export function holderNameMatches(a: string, b: string): boolean {
  const ta = new Set(nameTokenSet(a));
  const tb = new Set(nameTokenSet(b));
  if (ta.size === 0 || tb.size === 0) return false;
  const [short, long] = ta.size <= tb.size ? [ta, tb] : [tb, ta];
  if (short.size < 2) return false;
  for (const t of short) if (!long.has(t)) return false;
  return true;
}

/** Tokens ≥ 3 caracteres, minúsculas sin diacríticos, para comparar nombres de cuentas. */
export function nameTokens(s: string): string[] {
  return s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9ñ]+/)
    .filter((t) => t.length >= 3);
}

export type AccountForSuggestion = {
  id: string;
  name: string;
  type: "bank" | "credit_card" | "cash" | "wallet" | "other";
  currency: string;
  archived: boolean;
};

const COMPATIBLE_TYPE: Record<ExternalAccount["kind"], AccountForSuggestion["type"]> = {
  checking: "bank",
  savings: "bank",
  credit_card: "credit_card",
  wallet: "wallet",
};

/** Tipo de cuenta de moneytor que corresponde a un tipo de cuenta del banco. */
export function compatibleAccountType(
  kind: ExternalAccount["kind"],
): AccountForSuggestion["type"] {
  return COMPATIBLE_TYPE[kind];
}

/**
 * Mejor cuenta activa de la MISMA moneda y del tipo compatible (nunca de otro tipo), que no esté
 * en `takenAccountIds`. Puntaje = nº de tokens compartidos del nombre; empate → nombre asc.
 * null si no hay ninguna candidata.
 */
export function suggestAccount(
  external: ExternalAccount,
  accounts: AccountForSuggestion[],
  opts?: { takenAccountIds?: ReadonlySet<string> },
): AccountForSuggestion | null {
  const extTokens = new Set(nameTokens(external.name));
  const wantedType = compatibleAccountType(external.kind);
  let best: { account: AccountForSuggestion; score: number } | null = null;
  for (const account of accounts) {
    if (account.archived || account.currency !== external.currency) continue;
    if (account.type !== wantedType) continue;
    if (opts?.takenAccountIds?.has(account.id)) continue;
    let score = 0;
    for (const t of new Set(nameTokens(account.name))) if (extTokens.has(t)) score++;
    if (
      !best ||
      score > best.score ||
      (score === best.score && account.name.localeCompare(best.account.name) < 0)
    ) {
      best = { account, score };
    }
  }
  return best ? best.account : null;
}
