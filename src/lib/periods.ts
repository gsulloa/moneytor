// Periodos de presupuesto. Puro y sin imports (lo corre `node --test`).
// Semanas ISO (lunes a domingo); meses calendario. Fechas "YYYY-MM-DD".

/** Zona horaria con la que se decide qué día es "hoy". Cambiar aquí si el usuario se muda. */
export const APP_TIME_ZONE = "Europe/Madrid";

export type Period = "weekly" | "monthly";
export type PeriodRange = { start: string; end: string }; // ambos inclusivos, "YYYY-MM-DD"

/** Fecha "YYYY-MM-DD" de `now` en `timeZone` (default APP_TIME_ZONE). */
export function todayInTimeZone(timeZone: string = APP_TIME_ZONE, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function toIso(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, "0");
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Rango inclusivo del periodo que contiene `dateIso` (se asume fecha válida). */
export function periodFor(dateIso: string, period: Period): PeriodRange {
  const [y, m, d] = dateIso.split("-").map(Number);
  if (period === "weekly") {
    const base = new Date(Date.UTC(y, m - 1, d));
    const offset = (base.getUTCDay() + 6) % 7; // lunes = 0
    return {
      start: toIso(new Date(Date.UTC(y, m - 1, d - offset))),
      end: toIso(new Date(Date.UTC(y, m - 1, d - offset + 6))),
    };
  }
  return {
    start: toIso(new Date(Date.UTC(y, m - 1, 1))),
    end: toIso(new Date(Date.UTC(y, m, 0))),
  };
}

/**
 * `starts_on` de un presupuesto nuevo: hoy, salvo que se cree mirando un periodo pasado
 * (`referenceDate` < hoy). En ese caso empieza al inicio del periodo visto (lunes o día 1
 * según `period`) para que aparezca en esa vista. Nunca después de hoy. Fechas "YYYY-MM-DD"
 * (la comparación de strings ISO equivale a la de fechas).
 */
export function budgetStartsOn(today: string, referenceDate: string | null, period: Period): string {
  if (!referenceDate || referenceDate >= today) return today;
  const start = periodFor(referenceDate, period).start;
  return start < today ? start : today;
}

// --- MT-12: dashboard con día, semana, mes, año y rango ---

export type PeriodKind = "day" | "week" | "month" | "year" | "range";
export const PERIOD_KINDS: readonly PeriodKind[] = ["day", "week", "month", "year", "range"];
export const MAX_RANGE_DAYS = 366;

const MS_PER_DAY = 86400000;

function utcMs(dateIso: string): number {
  const [y, m, d] = dateIso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

/** `dateIso` + `days` (puede ser negativo). Se asume fecha válida. */
export function addDays(dateIso: string, days: number): string {
  const [y, m, d] = dateIso.split("-").map(Number);
  return toIso(new Date(Date.UTC(y, m - 1, d + days)));
}

/** Días del rango con ambos extremos incluidos (start == end → 1). */
export function rangeDays(range: PeriodRange): number {
  return Math.round((utcMs(range.end) - utcMs(range.start)) / MS_PER_DAY) + 1;
}

export function dayRange(dateIso: string): PeriodRange {
  return { start: dateIso, end: dateIso };
}

export function yearRange(dateIso: string): PeriodRange {
  const y = dateIso.slice(0, 4);
  return { start: `${y}-01-01`, end: `${y}-12-31` };
}

export function rangeFor(kind: Exclude<PeriodKind, "range">, dateIso: string): PeriodRange {
  switch (kind) {
    case "day":
      return dayRange(dateIso);
    case "week":
      return periodFor(dateIso, "weekly");
    case "month":
      return periodFor(dateIso, "monthly");
    case "year":
      return yearRange(dateIso);
  }
}

/** Rango personalizado validado (se asumen fechas ISO válidas). null si start > end o supera MAX_RANGE_DAYS. */
export function customRange(start: string, end: string): PeriodRange | null {
  if (start > end) return null;
  const range = { start, end };
  if (rangeDays(range) > MAX_RANGE_DAYS) return null;
  return range;
}

/** Día 1 del mes que está `months - 1` meses antes del mes de `today`. ("2026-11-10", 12) → "2025-12-01". */
export function monthsBackStart(today: string, months: number): string {
  const [y, m] = today.split("-").map(Number);
  return toIso(new Date(Date.UTC(y, m - 1 - (months - 1), 1)));
}

/** Claves "YYYY-MM" de los últimos `months` meses, del más nuevo al más viejo. ("2026-11-10", 3) → ["2026-11","2026-10","2026-09"]. */
export function lastMonthKeys(today: string, months: number): string[] {
  const [y, m] = today.split("-").map(Number);
  return Array.from({ length: months }, (_, k) =>
    toIso(new Date(Date.UTC(y, m - 1 - k, 1))).slice(0, 7),
  );
}

/** Periodo anterior (-1) o siguiente (+1) del mismo tipo. */
export function shiftPeriod(range: PeriodRange, kind: PeriodKind, step: 1 | -1): PeriodRange {
  const [y, m] = range.start.split("-").map(Number);
  switch (kind) {
    case "day":
      return dayRange(addDays(range.start, step));
    case "week":
      return { start: addDays(range.start, 7 * step), end: addDays(range.end, 7 * step) };
    case "month":
      return periodFor(toIso(new Date(Date.UTC(y, m - 1 + step, 1))), "monthly");
    case "year":
      return yearRange(toIso(new Date(Date.UTC(y + step, 0, 1))));
    case "range": {
      const n = rangeDays(range);
      return { start: addDays(range.start, n * step), end: addDays(range.end, n * step) };
    }
  }
}
