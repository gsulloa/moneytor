// Saneamiento de glosas ANTES de enviarlas a Codex. Puro.
import { personNameVariants, sanitizeText } from "../../bank-sync/core/sanitize.ts";

export const OWNER_TOKEN = "[titular]";
export const PERSON_TOKEN = "[persona]";

const NON_PERSON_WORDS = new Set([
  "CUENTA",
  "CTA",
  "TERCEROS",
  "OTRO",
  "OTROS",
  "OTRA",
  "OTRAS",
  "LINEA",
  "TARJETA",
  "TC",
  "AHORRO",
  "CREDITO",
  "BANCO",
]);

const THIRD_PARTY_RE =
  /\b(TRANSFERENCIA|TRANSF\.?|TRASPASO|TEF|ENVIO|ENVÍO|PAGO)\s+(A|DE|DESDE|PARA)\s+([\p{L}][\p{L}.' ]*)/giu;

const stripAccents = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "");

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Nombre completo del titular y sus variantes (con y sin tildes), largas primero. */
export function ownerNameVariants(fullName: string | null): string[] {
  const clean = fullName?.trim() ?? "";
  if (clean === "") return [];
  const all = [clean, stripAccents(clean), ...personNameVariants(clean)];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of all) {
    const key = v.toLowerCase();
    if (v.length < 4 || seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out.sort((a, b) => b.length - a.length);
}

export function sanitizeNoteForPrompt(note: string, ownerVariants: readonly string[]): string {
  let out = note;
  for (const v of ownerVariants) {
    if (v.length === 0) continue;
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(v)}(?![\\p{L}\\p{N}])`, "giu");
    out = out.replace(re, OWNER_TOKEN);
  }
  out = out.replace(THIRD_PARTY_RE, (match, verb: string, prep: string, rest: string) => {
    const first = stripAccents(rest.trim().split(/\s+/)[0] ?? "").toUpperCase();
    if (NON_PERSON_WORDS.has(first)) return match;
    const trailing = /\s$/.test(rest) ? " " : "";
    return `${verb} ${prep} ${PERSON_TOKEN}${trailing}`;
  });
  out = sanitizeText(out);
  return out.replace(/\s+/g, " ").trim();
}
