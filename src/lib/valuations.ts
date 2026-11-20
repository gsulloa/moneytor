import { formatSignedMoney } from "./money.ts";
import { periodFor, yearRange, type PeriodRange } from "./periods.ts";

/** Diferencia a registrar: valor informado − saldo de la app a esa fecha. 0 = no se registra nada. */
export function valuationDiffMinor(reportedMinor: number, appBalanceMinor: number): number {
  return reportedMinor - appBalanceMinor;
}

/** Rangos inclusivos del mes y el año que contienen `today` ("YYYY-MM-DD"). */
export function rentabilityRanges(today: string): { month: PeriodRange; year: PeriodRange } {
  return { month: periodFor(today, "monthly"), year: yearRange(today) };
}

/** Vista previa del diálogo (cliente). Solo tiene sentido si la fecha es hoy. */
export function previewValuation(input: { balanceMinor: number; reportedMinor: number }): {
  diffMinor: number;
  newBalanceMinor: number;
} {
  const diffMinor = valuationDiffMinor(input.reportedMinor, input.balanceMinor);
  return { diffMinor, newBalanceMinor: input.balanceMinor + diffMinor };
}

/** "Rentabilidad: +$12.345 este mes · −$500 en 2026". */
export function rentabilityText(
  v: { monthMinor: number; yearMinor: number },
  currency: string,
  year: string,
): string {
  return `Rentabilidad: ${formatSignedMoney(v.monthMinor, currency)} este mes · ${formatSignedMoney(v.yearMinor, currency)} en ${year}`;
}
