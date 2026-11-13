import { z } from "zod";
import type { BudgetFxUsed } from "./budget-fx";
import { CURRENCY_CODES, type CurrencyCode } from "./money";
import type { Period, PeriodRange } from "./periods";
import { isValidIsoDate } from "./transactions";

export const BUDGET_PERIODS = ["monthly", "weekly"] as const; // orden de la UI
export type BudgetPeriodValue = (typeof BUDGET_PERIODS)[number];
export const BUDGET_PERIOD_LABELS: Record<BudgetPeriodValue, string> = {
  monthly: "Mensual",
  weekly: "Semanal",
};
export const BUDGET_WARNING_PERCENT = 80;

export type BudgetStatus = "ok" | "warning" | "exceeded";

export type BudgetListItem = {
  id: string;
  categoryId: string;
  categoryName: string;
  categoryColor: string | null;
  categoryIcon: string | null;
  categoryArchived: boolean;
  period: BudgetPeriodValue;
  amountMinor: number;
  currency: string;
  startsOn: string; // "YYYY-MM-DD"
  periodStart: string; // periodo mostrado, inclusivo
  periodEnd: string;
  spentMinor: number; // total del periodo en la moneda del presupuesto: nativo + convertido
  spentNativeMinor: number; // gastos en cuentas de la misma moneda
  spentConvertedMinor: number; // gastos en otras monedas ya convertidos
  unconvertedCount: number; // gastos en otra moneda sin tasa (fuera del total)
  fxUsed: BudgetFxUsed[]; // tasas usadas (vacío = sin conversión)
};

export function isBudgetApproximate(b: Pick<BudgetListItem, "fxUsed">): boolean {
  return b.fxUsed.length > 0;
}

export type BudgetCategoryOption = {
  id: string;
  name: string;
  color: string | null;
  icon: string | null;
};

export type BudgetInput = {
  categoryId: string;
  period: BudgetPeriodValue;
  amountMinor: number;
  currency: CurrencyCode;
};
export type BudgetUpdateInput = Omit<BudgetInput, "categoryId">;

export type BudgetFormField = "categoryId" | "period" | "currency" | "amount";
export type SaveBudgetResult =
  | { ok: true; message: string }
  | { ok: false; message: string; fieldErrors?: Partial<Record<BudgetFormField, string>> };
export type BudgetActionResult = { ok: true; message: string } | { ok: false; message: string };

const INVALID_MONEY = "Monto inválido. Usa el formato 100.000 o 1.234,56.";
export const budgetIdSchema = z.uuid({ error: "Presupuesto inválido." });
export const budgetFieldsSchema = z.object({
  period: z.enum(BUDGET_PERIODS, { error: "Elige si es semanal o mensual." }),
  currency: z.enum(CURRENCY_CODES, { error: "Elige una moneda válida." }),
  amount: z
    .string({ error: "Ingresa un monto." })
    .trim()
    .min(1, { error: "Ingresa un monto." })
    .max(30, { error: INVALID_MONEY }),
});
export const createBudgetSchema = budgetFieldsSchema.extend({
  categoryId: z.uuid({ error: "Elige una categoría de gasto." }),
});

/** Estado según gasto vs límite (BigInt, sin float). limit > 0 garantizado por la DB. */
export function budgetStatus(spentMinor: number, limitMinor: number): BudgetStatus {
  const spent = BigInt(spentMinor);
  const limit = BigInt(limitMinor);
  if (spent >= limit) return "exceeded";
  if (spent * BigInt(100) >= limit * BigInt(BUDGET_WARNING_PERCENT)) return "warning";
  return "ok";
}

/** Porcentaje usado, truncado (puede pasar de 100). */
export function budgetPercent(spentMinor: number, limitMinor: number): number {
  return Number((BigInt(spentMinor) * BigInt(100)) / BigInt(limitMinor));
}

/** `?fecha=YYYY-MM-DD` válida o null. */
export function parseBudgetSearchParams(raw: Record<string, string | string[] | undefined>): {
  fecha: string | null;
} {
  const v = Array.isArray(raw.fecha) ? raw.fecha[0] : raw.fecha;
  return { fecha: typeof v === "string" && isValidIsoDate(v) ? v : null };
}

const monthFormatter = new Intl.DateTimeFormat("es-CL", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const dayMonthFormatter = new Intl.DateTimeFormat("es-CL", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const fullShortFormatter = new Intl.DateTimeFormat("es-CL", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const longDateFormatter = new Intl.DateTimeFormat("es-CL", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

function isoToUtc(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/** "noviembre de 2026" (mensual) o "2 nov – 8 nov 2026" (semanal). */
export function formatPeriodLabel(range: PeriodRange, period: Period): string {
  if (period === "monthly") return monthFormatter.format(isoToUtc(range.start));
  return `${dayMonthFormatter.format(isoToUtc(range.start))} – ${fullShortFormatter.format(isoToUtc(range.end))}`;
}

/** "7 de noviembre de 2026". */
export function formatShortDate(iso: string): string {
  return longDateFormatter.format(isoToUtc(iso));
}
