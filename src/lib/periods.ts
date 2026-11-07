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
