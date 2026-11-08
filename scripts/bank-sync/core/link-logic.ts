// Lógica pura del enlazador (--link/--relink): opciones, advertencias, cuenta nueva y validación.
import { z } from "zod";
import {
  ACCOUNT_NAME_MAX,
  ACCOUNT_TYPES,
  ACCOUNT_TYPE_LABELS,
} from "../../../src/lib/accounts.ts";
import type { AccountInput, AccountTypeValue } from "../../../src/lib/accounts.ts";
import { CURRENCY_CODES, isCurrencyCode, parseMoneyInput } from "../../../src/lib/money.ts";
import type { CurrencyCode } from "../../../src/lib/money.ts";
import type { ExternalAccount } from "./provider.ts";
import { compatibleAccountType, suggestAccount } from "./text.ts";
import type { AccountForSuggestion } from "./text.ts";

export type AnyAccountLink = { provider: string; externalRef: string; accountId: string };
export type LinkWarning =
  | { kind: "other_type"; accountType: AccountTypeValue; expected: AccountTypeValue }
  | { kind: "already_linked"; links: { provider: string; externalRef: string }[] };
export type LinkOption = {
  account: AccountForSuggestion;
  suggested: boolean;
  warnings: LinkWarning[];
};

/**
 * Cuentas activas de la misma moneda, ordenadas: sugerida, luego mismo tipo, luego otro tipo;
 * dentro de cada grupo, nombre asc. `links` son todos los enlaces del usuario (todos los
 * proveedores) más los decididos en la sesión; el enlace propio (providerId, ref) se ignora.
 */
export function buildLinkOptions(input: {
  external: ExternalAccount;
  providerId: string;
  accounts: AccountForSuggestion[];
  links: AnyAccountLink[];
}): LinkOption[] {
  const { external, providerId } = input;
  const foreign = input.links.filter(
    (l) => !(l.provider === providerId && l.externalRef === external.ref),
  );
  const takenAccountIds = new Set(foreign.map((l) => l.accountId));
  const suggestedId = suggestAccount(external, input.accounts, { takenAccountIds })?.id ?? null;
  const expected = compatibleAccountType(external.kind);

  const options: LinkOption[] = input.accounts
    .filter((a) => !a.archived && a.currency === external.currency)
    .map((account) => {
      const warnings: LinkWarning[] = [];
      if (account.type !== expected) {
        warnings.push({ kind: "other_type", accountType: account.type, expected });
      }
      const links = foreign
        .filter((l) => l.accountId === account.id)
        .map((l) => ({ provider: l.provider, externalRef: l.externalRef }));
      if (links.length > 0) warnings.push({ kind: "already_linked", links });
      return { account, suggested: account.id === suggestedId, warnings };
    });

  const rank = (o: LinkOption) => (o.suggested ? 0 : o.account.type === expected ? 1 : 2);
  return options.sort(
    (a, b) => rank(a) - rank(b) || a.account.name.localeCompare(b.account.name),
  );
}

export function describeOption(o: LinkOption): string {
  const parts: string[] = [];
  if (o.suggested) parts.push("sugerida");
  for (const w of o.warnings) {
    if (w.kind === "other_type") parts.push(`otro tipo: ${ACCOUNT_TYPE_LABELS[o.account.type]}`);
    else parts.push(`ya enlazada a ${w.links.map((l) => `${l.provider} ${l.externalRef}`).join(", ")}`);
  }
  return parts.length > 0 ? `${o.account.name} (${parts.join("; ")})` : o.account.name;
}

export function linkWarningMessages(o: LinkOption, external: ExternalAccount): string[] {
  void external;
  const lines: string[] = [];
  for (const w of o.warnings) {
    if (w.kind === "other_type") {
      lines.push(
        `«${o.account.name}» es de tipo «${ACCOUNT_TYPE_LABELS[w.accountType]}» y esta cuenta del banco corresponde a «${ACCOUNT_TYPE_LABELS[w.expected]}».`,
      );
    } else {
      lines.push(
        `«${o.account.name}» ya está enlazada a ${w.links.map((l) => `${l.provider} ${l.externalRef}`).join(", ")}.`,
      );
    }
  }
  if (lines.length > 0) lines.push("Las transferencias entre estas cuentas no se van a detectar.");
  return lines;
}

/** Valores prellenados para "Crear cuenta nueva"; null si moneytor no soporta la moneda. */
export function defaultNewAccount(
  external: ExternalAccount,
): { name: string; type: AccountTypeValue; currency: CurrencyCode } | null {
  if (!isCurrencyCode(external.currency)) return null;
  const currency = external.currency;
  let name = external.name.trim();
  if (currency !== "CLP" && !new RegExp(`\\b${currency}\\b`, "i").test(name)) {
    name = `${name} ${currency}`;
  }
  return {
    name: name.slice(0, ACCOUNT_NAME_MAX).trim(),
    type: compatibleAccountType(external.kind),
    currency,
  };
}

const newAccountSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: "Ingresa un nombre." })
    .max(ACCOUNT_NAME_MAX, { error: `Máximo ${ACCOUNT_NAME_MAX} caracteres.` }),
  type: z.enum(ACCOUNT_TYPES, { error: "Elige un tipo de cuenta." }),
  currency: z.enum(CURRENCY_CODES, { error: "Moneda no soportada por moneytor." }),
  initialBalance: z.string().trim().max(30, { error: "Monto inválido." }),
});

type NewAccountField = "name" | "type" | "currency" | "initialBalance";

/** Mismas reglas que `accountFormSchema` de la app (src/app/actions/accounts.ts). */
export function parseNewAccountInput(values: {
  name: string;
  type: string;
  currency: string;
  initialBalance: string;
}):
  | { ok: true; input: AccountInput }
  | { ok: false; errors: Partial<Record<NewAccountField, string>> } {
  const errors: Partial<Record<NewAccountField, string>> = {};
  const parsed = newAccountSchema.safeParse(values);
  if (!parsed.success) {
    const flat = z.flattenError(parsed.error).fieldErrors as Partial<
      Record<NewAccountField, string[]>
    >;
    for (const key of Object.keys(flat) as NewAccountField[]) {
      const first = flat[key]?.[0];
      if (first) errors[key] = first;
    }
    return { ok: false, errors };
  }
  const raw = parsed.data.initialBalance === "" ? "0" : parsed.data.initialBalance;
  const money = parseMoneyInput(raw, parsed.data.currency, { allowNegative: true });
  if (!money.ok) return { ok: false, errors: { initialBalance: money.error } };
  return {
    ok: true,
    input: {
      name: parsed.data.name,
      type: parsed.data.type,
      currency: parsed.data.currency,
      initialBalanceMinor: money.minor,
    },
  };
}

export function isExplicitYes(answer: string): boolean {
  return /^(s|si|sí)$/i.test(answer.trim());
}
