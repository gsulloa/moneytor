// Constantes y tipos de cuentas seguros para el cliente (sin imports de db ni server).
import type { AccountReconciliation } from "./balance-reconciliation";
import type { CurrencyCode } from "./money";

export const ACCOUNT_TYPES = ["bank", "credit_card", "cash", "wallet", "other"] as const;
export type AccountTypeValue = (typeof ACCOUNT_TYPES)[number];
export const ACCOUNT_TYPE_LABELS: Record<AccountTypeValue, string> = {
  bank: "Banco",
  credit_card: "Tarjeta de crédito",
  cash: "Efectivo",
  wallet: "Billetera",
  other: "Otra",
};
export const ACCOUNT_NAME_MAX = 60;

export type AccountValuationSummary = { monthMinor: number; yearMinor: number };

export type AccountListItem = {
  id: string;
  name: string;
  type: AccountTypeValue;
  currency: string; // puede ser una moneda fuera de CURRENCY_CODES (insertada a mano); mostrar solo con formatMoney
  initialBalanceMinor: number;
  balanceMinor: number;
  archived: boolean;
  hasTransactions: boolean;
  reconciliation?: AccountReconciliation | null; // #116: saldo del banco vs app a la fecha del snapshot
  valuation?: AccountValuationSummary | null; // #119: null si la cuenta no tiene ajustes
};

export type UpdateValueInput = { accountId: string; value: string; date: string };

export type AdjustBalanceInput =
  | { accountId: string; mode: "snapshot" }
  | { accountId: string; mode: "manual"; amount: string };

export type AccountInput = {
  name: string;
  type: AccountTypeValue;
  currency: CurrencyCode;
  initialBalanceMinor: number;
};

export type AccountFormField = "name" | "type" | "currency" | "initialBalance";
export type AccountFormState =
  | { status: "idle" }
  | { status: "success"; message: string }
  | {
      status: "error";
      message: string;
      fieldErrors?: Partial<Record<AccountFormField, string>>;
      values?: { name: string; type: string; currency: string; initialBalance: string };
    };
export type AccountActionResult = { ok: true; message: string } | { ok: false; message: string };
export const initialAccountFormState: AccountFormState = { status: "idle" };
