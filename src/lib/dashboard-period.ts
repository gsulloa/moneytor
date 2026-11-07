// Estado del dashboard en la URL (MT-12): periodo, fecha de referencia, rango y moneda.
// Puro; lo corre `node --test`. Los imports de runtime llevan extensión `.ts`.
import {
  PERIOD_KINDS,
  customRange,
  rangeFor,
  shiftPeriod,
  type PeriodKind,
  type PeriodRange,
} from "./periods.ts";
import { isValidIsoDate } from "./transactions.ts";

export const PERIOD_KIND_PARAMS: Record<PeriodKind, string> = {
  day: "dia",
  week: "semana",
  month: "mes",
  year: "anio",
  range: "rango",
};
export const PERIOD_KIND_LABELS: Record<PeriodKind, string> = {
  day: "Día",
  week: "Semana",
  month: "Mes",
  year: "Año",
  range: "Rango",
};

export type DashboardPeriod = { kind: PeriodKind; range: PeriodRange; referenceDate: string };
export type ParsedDashboardParams = DashboardPeriod & {
  /** `moneda` validada con /^[A-Z]{3}$/, o null. */
  currency: string | null;
  /** true si pidieron periodo=rango y el rango no era válido (se cae al mes actual). */
  invalidRange: boolean;
};

type RawParams = Record<string, string | string[] | undefined>;

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

function kindFromParam(value: string | undefined): PeriodKind {
  const found = PERIOD_KINDS.find((k) => PERIOD_KIND_PARAMS[k] === value);
  return found ?? "month";
}

export function parseDashboardSearchParams(raw: RawParams, today: string): ParsedDashboardParams {
  const kind = kindFromParam(first(raw.periodo));
  const monedaRaw = first(raw.moneda);
  const currency = monedaRaw !== undefined && /^[A-Z]{3}$/.test(monedaRaw) ? monedaRaw : null;

  if (kind === "range") {
    const desde = first(raw.desde);
    const hasta = first(raw.hasta);
    const range =
      desde !== undefined && hasta !== undefined && isValidIsoDate(desde) && isValidIsoDate(hasta)
        ? customRange(desde, hasta)
        : null;
    if (range) {
      return { kind: "range", range, referenceDate: range.end, currency, invalidRange: false };
    }
    return {
      kind: "month",
      range: rangeFor("month", today),
      referenceDate: today,
      currency,
      invalidRange: true,
    };
  }

  const fecha = first(raw.fecha);
  const referenceDate = fecha !== undefined && isValidIsoDate(fecha) ? fecha : today;
  return {
    kind,
    range: rangeFor(kind, referenceDate),
    referenceDate,
    currency,
    invalidRange: false,
  };
}

export function dashboardHref(p: DashboardPeriod & { currency?: string | null }): string {
  const q = new URLSearchParams();
  q.set("periodo", PERIOD_KIND_PARAMS[p.kind]);
  if (p.kind === "range") {
    q.set("desde", p.range.start);
    q.set("hasta", p.range.end);
  } else {
    q.set("fecha", p.referenceDate);
  }
  if (p.currency) q.set("moneda", p.currency);
  return `/dashboard?${q.toString()}`;
}

export function periodOf(kind: PeriodKind, referenceDate: string, range?: PeriodRange): DashboardPeriod {
  if (kind === "range") {
    if (!range) throw new Error("periodOf(range) requiere un rango");
    return { kind, range, referenceDate: range.end };
  }
  return { kind, range: rangeFor(kind, referenceDate), referenceDate };
}

export function shiftedPeriod(p: DashboardPeriod, step: 1 | -1, today: string): DashboardPeriod {
  const r = shiftPeriod(p.range, p.kind, step);
  if (p.kind === "range") return { kind: "range", range: r, referenceDate: r.end };
  const referenceDate = r.start <= today && today <= r.end ? today : r.start;
  return { kind: p.kind, range: r, referenceDate };
}

export function switchKind(p: DashboardPeriod, kind: PeriodKind): DashboardPeriod {
  if (kind === "range") return { kind: "range", range: p.range, referenceDate: p.range.end };
  return periodOf(kind, p.referenceDate);
}

export function todayPeriod(kind: PeriodKind, today: string): DashboardPeriod {
  return periodOf(kind === "range" ? "month" : kind, today);
}

export function isCurrentPeriod(p: DashboardPeriod, today: string): boolean {
  return p.kind !== "range" && p.range.start <= today && today <= p.range.end;
}

// --- Etiquetas es-CL (sin formatRange: devuelve "de") ---

const dayFormatter = new Intl.DateTimeFormat("es-CL", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const monthFormatter = new Intl.DateTimeFormat("es-CL", { month: "long", year: "numeric", timeZone: "UTC" });
const partsFormatter = new Intl.DateTimeFormat("es-CL", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

function utcDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function part(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  return parts.find((p) => p.type === type)?.value ?? "";
}

function stripDot(s: string): string {
  return s.replace(/\.$/, "");
}

function formatSpan(start: string, end: string): string {
  const a = partsFormatter.formatToParts(utcDate(start));
  const b = partsFormatter.formatToParts(utcDate(end));
  const [da, ma, ya] = [part(a, "day"), stripDot(part(a, "month")), part(a, "year")];
  const [db, mb, yb] = [part(b, "day"), stripDot(part(b, "month")), part(b, "year")];
  if (start === end) return `${da} ${ma} ${ya}`;
  if (ma === mb && ya === yb) return `${da}–${db} ${mb} ${yb}`;
  if (ya === yb) return `${da} ${ma} – ${db} ${mb} ${yb}`;
  return `${da} ${ma} ${ya} – ${db} ${mb} ${yb}`;
}

/** Etiqueta en minúsculas; la UI pone la mayúscula inicial con `first-letter:uppercase`. */
export function formatDashboardPeriodLabel(p: DashboardPeriod): string {
  switch (p.kind) {
    case "day": {
      const parts = dayFormatter.formatToParts(utcDate(p.range.start));
      const weekday = stripDot(part(parts, "weekday"));
      return `${weekday}, ${part(parts, "day")} ${stripDot(part(parts, "month"))} ${part(parts, "year")}`;
    }
    case "month": {
      const parts = monthFormatter.formatToParts(utcDate(p.range.start));
      return `${part(parts, "month")} ${part(parts, "year")}`;
    }
    case "year":
      return p.range.start.slice(0, 4);
    case "week":
    case "range":
      return formatSpan(p.range.start, p.range.end);
  }
}
