// Tipos y helpers puros del ingreso rápido (MT-12). Solo tipos importados: sin extensión `.ts`.
import type { CurrencyCode } from "./money";
import type { CategoryOption, EntryType } from "./transactions";

export type QuickEntryPayload = {
  type: EntryType;
  categoryId: string | null;
  /** Abre el sheet con la grilla completa de categorías desplegada. */
  expandCategories?: boolean;
};
export type QuickEntryAccount = { id: string; name: string; currency: CurrencyCode };

export const LAST_ACCOUNT_STORAGE_KEY = "moneytor.quickEntry.lastAccountId";

/**
 * Cuenta inicial: la última usada si sigue en `accounts` y es de `preferredCurrency`; si no, la
 * primera de esa moneda; si no, la primera; si no, "".
 */
export function pickInitialAccountId(
  accounts: QuickEntryAccount[],
  preferredCurrency: string,
  lastId: string | null,
): string {
  const last = lastId ? accounts.find((a) => a.id === lastId) : undefined;
  if (last && last.currency === preferredCurrency) return last.id;
  return (
    accounts.find((a) => a.currency === preferredCurrency)?.id ?? accounts[0]?.id ?? ""
  );
}

/**
 * `requestedId` si es una categoría activa del tipo; si no, la única del tipo si hay exactamente
 * una; si no, "".
 */
export function pickInitialCategoryId(
  categories: CategoryOption[],
  type: EntryType,
  requestedId: string | null,
): string {
  const ofType = categories.filter((c) => c.kind === type && !c.archived);
  if (requestedId && ofType.some((c) => c.id === requestedId)) return requestedId;
  return ofType.length === 1 ? ofType[0].id : "";
}
