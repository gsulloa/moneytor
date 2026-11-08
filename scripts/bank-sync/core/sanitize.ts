// Enmascarado de datos sensibles para logs, tablas y capturas. Puro.

/** "****" + últimos `keep` caracteres alfanuméricos; si hay ≤ keep → "****". */
export function maskTail(value: string, keep = 4): string {
  const alnum = value.replace(/[^a-zA-Z0-9]/g, "");
  if (alnum.length <= keep) return "****";
  return `****${alnum.slice(-keep)}`;
}

export const RUT_RE = /\b\d{1,2}(?:\.\d{3}){2}-[\dkK]\b|\b\d{7,8}-[\dkK]\b/g;
export const EMAIL_RE = /[^\s@"'<>]+@[^\s@"'<>]+\.[a-z]{2,}/gi;
export const CARD_GROUPS_RE = /\b\d{4}(?:[ -]\d{4}){2,3}\b/g;
// ≥ 9: no toca fechas "20261015" ni montos CLP de 8 dígitos.
export const IBAN_RE = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?\b/g;
export const LONG_DIGITS_RE = /\b\d{9,19}\b/g;

export type RegisteredValues = {
  secrets: readonly string[];
  pii: readonly string[];
  /** Variantes de nombres de persona: se reemplazan por palabra completa con "[redactado]". */
  names?: readonly string[];
};

const stripAccents = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "");

/**
 * Variantes abreviadas de un nombre de persona (inicial + apellido, apellidos, apellido solo),
 * con y sin tildes. [] si el valor no parece un nombre (dígitos, símbolos o una sola palabra).
 * Heurístico: asume "Nombre [Segundo] Apellido1 [Apellido2]".
 */
export function personNameVariants(fullName: string): string[] {
  const clean = fullName.trim().replace(/\s+/g, " ");
  if (clean === "" || /\d/.test(clean) || !/^\p{L}[\p{L}'.\- ]*$/u.test(clean)) return [];
  const tokens = clean
    .split(" ")
    .map((t) => t.replace(/\.+$/, ""))
    .filter((t) => t !== "");
  if (tokens.length < 2) return [];
  const out: string[] = [];
  for (const t of [tokens, tokens.map(stripAccents)]) {
    const n = t.length;
    const given = t[0];
    const ini = t[0][0];
    const surnames = n >= 3 ? [t[n - 2], t[n - 1]] : [t[n - 1]];
    out.push(
      `${given} ${surnames[0]}`,
      `${ini} ${surnames.join(" ")}`,
      `${ini}. ${surnames.join(" ")}`,
      `${ini} ${surnames[0]}`,
      `${ini}. ${surnames[0]}`,
      surnames.join(" "),
      ...surnames,
      t.join(" "),
    );
  }
  const seen = new Set<string>([clean.toLowerCase()]);
  const result: string[] = [];
  for (const v of out) {
    const key = v.toLowerCase();
    if (v.length < 4 || seen.has(key)) continue;
    seen.add(key);
    result.push(v);
  }
  return result;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function digitCount(s: string): number {
  return (s.match(/\d/g) ?? []).length;
}

/**
 * Orden: valores registrados (literal, sin distinguir mayúsculas, más largos primero) → secretos
 * "***", PII → maskTail si tiene ≥ 4 dígitos, si no "[redactado]"; luego EMAIL → "[email]";
 * RUT, CARD_GROUPS y LONG_DIGITS → maskTail(match).
 */
export function sanitizeText(text: string, registered?: RegisteredValues): string {
  let out = text;
  if (registered) {
    const entries = [
      ...registered.secrets.map((value) => ({ value, secret: true, boundary: false })),
      ...registered.pii.map((value) => ({ value, secret: false, boundary: false })),
      ...(registered.names ?? []).map((value) => ({ value, secret: false, boundary: true })),
    ]
      .filter((e) => e.value.length > 0)
      .sort((a, b) => b.value.length - a.value.length);
    for (const e of entries) {
      const replacement = e.secret
        ? "***"
        : digitCount(e.value) >= 4
          ? maskTail(e.value)
          : "[redactado]";
      const body = escapeRegExp(e.value);
      const re = e.boundary
        ? new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, "giu")
        : new RegExp(body, "gi");
      out = out.replace(re, () => replacement);
    }
  }
  out = out.replace(EMAIL_RE, "[email]");
  out = out.replace(IBAN_RE, (m) => (digitCount(m) >= 10 ? maskTail(m) : m));
  out = out.replace(RUT_RE, (m) => maskTail(m));
  out = out.replace(CARD_GROUPS_RE, (m) => maskTail(m));
  out = out.replace(LONG_DIGITS_RE, (m) => maskTail(m));
  return out;
}

const FULL_REDACT_KEYS = [
  "password",
  "passwd",
  "clave",
  "token",
  "secret",
  "authorization",
  "cookie",
  "session",
  "email",
  "correo",
  "nombre",
  "apellido",
  "titular",
  "firstname",
  "lastname",
  "fullname",
  "holdername",
  "customername",
  "ownername",
  "telefono",
  "phone",
];
const MASK_KEYS = [
  "rut",
  "dni",
  "accountnumber",
  "numerocuenta",
  "nrocuenta",
  "cardnumber",
  "numerotarjeta",
  "iban",
];
const HOLDER_PARENT_KEYS = ["holder", "titular", "cliente", "customer", "owner", "user"];

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[_\-\s]/g, "");
}

function keyMatches(key: string, list: readonly string[]): boolean {
  return list.some((k) => key === k || key.startsWith(k) || key.endsWith(k));
}

export function sanitizeJson(
  value: unknown,
  registered?: RegisteredValues,
  parentKey = "",
): unknown {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") return sanitizeText(value, registered);
  if (Array.isArray(value)) return value.map((v) => sanitizeJson(v, registered, parentKey));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [rawKey, v] of Object.entries(value as Record<string, unknown>)) {
      const key = normalizeKey(rawKey);
      if (v === null || v === undefined) {
        out[rawKey] = v;
      } else if (keyMatches(key, FULL_REDACT_KEYS)) {
        out[rawKey] = "[redactado]";
      } else if (key === "name" && HOLDER_PARENT_KEYS.includes(parentKey)) {
        out[rawKey] = "[redactado]";
      } else if (keyMatches(key, MASK_KEYS) || key === "pan") {
        out[rawKey] =
          typeof v === "string" || typeof v === "number" || typeof v === "bigint"
            ? maskTail(String(v))
            : sanitizeJson(v, registered, key);
      } else {
        out[rawKey] = sanitizeJson(v, registered, key);
      }
    }
    return out;
  }
  return value;
}

export type Redactor = {
  addSecret(...values: string[]): void; // ignora valores con < 4 caracteres
  addPii(...values: string[]): void; // ignora < 4 caracteres; registra también la variante solo dígitos/k y, si parece nombre de persona, variantes abreviadas
  /** Valores propios del usuario (p. ej. su --email) que NO se deben enmascarar en text(). */
  allow(...values: string[]): void;
  text(s: string): string;
  json(v: unknown): unknown;
};

export function createRedactor(): Redactor {
  const secrets = new Set<string>();
  const pii = new Set<string>();
  const names = new Set<string>();
  const allowed = new Set<string>();
  const registered = (): RegisteredValues => ({
    secrets: [...secrets],
    pii: [...pii],
    names: [...names],
  });
  return {
    allow(...values) {
      for (const v of values) if (typeof v === "string" && v.length >= 4) allowed.add(v);
    },
    addSecret(...values) {
      for (const v of values) if (typeof v === "string" && v.length >= 4) secrets.add(v);
    },
    addPii(...values) {
      for (const v of values) {
        if (typeof v !== "string" || v.length < 4) continue;
        pii.add(v);
        const compact = v.replace(/[^0-9kK]/g, "");
        if (digitCount(compact) >= 7 && compact !== v) pii.add(compact);
        for (const n of personNameVariants(v)) names.add(n);
      }
    },
    text(s) {
      // Los valores permitidos se dejan intactos; el resto del texto se sanea.
      const list = [...allowed].filter((v) => !secrets.has(v));
      if (list.length === 0) return sanitizeText(s, registered());
      const parts = s.split(new RegExp(`(${list.map(escapeRegExp).join("|")})`, "g"));
      return parts
        .map((part, i) => (i % 2 === 1 ? part : sanitizeText(part, registered())))
        .join("");
    },
    json: (v) => sanitizeJson(v, registered()),
  };
}
