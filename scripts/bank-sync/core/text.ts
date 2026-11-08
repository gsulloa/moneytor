// Utilidades de texto puras (glosas, comercios, nombres de cuentas).
import type { ExternalAccount } from "./provider.ts";

/** NFD sin diacríticos, MAYÚSCULAS, espacios colapsados, trim. */
export function normalizeDescription(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();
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

export const TRANSFER_HINT_RE =
  /\b(PAGO\s+(DE\s+)?(TARJETA|TC|TDC|CMR|VISA|MASTERCARD)|PAGO\s+RECIBIDO|TRASPASO|TRANSFERENCIA|TRANSF|TEF|WISE|CARGA\s+(DE\s+)?SALDO|ABONO\s+(DE\s+)?PAGO)\b/;

export function hasTransferHint(description: string): boolean {
  return TRANSFER_HINT_RE.test(normalizeDescription(description));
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
