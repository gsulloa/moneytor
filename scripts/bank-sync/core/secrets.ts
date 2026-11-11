// Oculta solo secretos (claves, tokens, cookies, Authorization, storage) en logs, tablas,
// capturas y diagnósticos. El resto (glosas, nombres, RUT, cuentas, emails, montos) se deja tal
// cual: herramienta personal (#102). Puro.
export const SECRET_MASK = "***";
export const SECRET_KEYS = [
  "password",
  "passwd",
  "clave",
  "token",
  "secret",
  "authorization",
  "cookie",
  "session",
  "storage",
] as const;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[_\-\s]/g, "");
}

function keyMatches(key: string, list: readonly string[]): boolean {
  return list.some((k) => key === k || key.startsWith(k) || key.endsWith(k));
}

/** Reemplaza cada secreto (literal, sin distinguir mayúsculas, más largos primero) por "***". */
export function scrubSecretsText(text: string, secrets: readonly string[]): string {
  let out = text;
  const list = secrets.filter((s) => s.length > 0).sort((a, b) => b.length - a.length);
  for (const s of list) {
    out = out.replace(new RegExp(escapeRegExp(s), "gi"), () => SECRET_MASK);
  }
  return out;
}

export function scrubSecretsJson(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") return scrubSecretsText(value, secrets);
  if (Array.isArray(value)) return value.map((v) => scrubSecretsJson(v, secrets));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [rawKey, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== null && v !== undefined && keyMatches(normalizeKey(rawKey), SECRET_KEYS)) {
        out[rawKey] = SECRET_MASK;
      } else {
        out[rawKey] = scrubSecretsJson(v, secrets);
      }
    }
    return out;
  }
  return value;
}

export type SecretScrubber = {
  /** Registra secretos; ignora valores que no sean string o tengan < 4 caracteres. */
  addSecret(...values: string[]): void;
  text(s: string): string;
  json(v: unknown): unknown;
};

export function createSecretScrubber(): SecretScrubber {
  const secrets = new Set<string>();
  return {
    addSecret(...values) {
      for (const v of values) {
        if (typeof v === "string" && v.length >= 4) secrets.add(v);
      }
    },
    text: (s) => scrubSecretsText(s, [...secrets]),
    json: (v) => scrubSecretsJson(v, [...secrets]),
  };
}
