import { test } from "node:test";
import assert from "node:assert/strict";
import {
  dashboardHref,
  formatDashboardPeriodLabel,
  isCurrentPeriod,
  parseDashboardSearchParams,
  periodOf,
  shiftedPeriod,
  switchKind,
  todayPeriod,
} from "./dashboard-period.ts";

const today = "2026-11-07";

test("parse: sin params = mes actual", () => {
  assert.deepEqual(parseDashboardSearchParams({}, today), {
    kind: "month",
    range: { start: "2026-11-01", end: "2026-11-30" },
    referenceDate: today,
    currency: null,
    invalidRange: false,
  });
});

test("parse: tipos y fechas", () => {
  assert.equal(parseDashboardSearchParams({ periodo: "xx" }, today).kind, "month");
  assert.deepEqual(parseDashboardSearchParams({ periodo: "semana", fecha: "2026-11-07" }, today).range, {
    start: "2026-11-02",
    end: "2026-11-08",
  });
  const day = parseDashboardSearchParams({ periodo: "dia", fecha: "2026-02-30" }, today);
  assert.deepEqual(day.range, { start: today, end: today });
  assert.equal(day.referenceDate, today);
  assert.deepEqual(parseDashboardSearchParams({ periodo: "anio", fecha: "2025-06-01" }, today).range, {
    start: "2025-01-01",
    end: "2025-12-31",
  });
  // URL vieja: solo ?fecha= => mes de esa fecha
  const old = parseDashboardSearchParams({ fecha: "2026-09-20" }, today);
  assert.equal(old.kind, "month");
  assert.deepEqual(old.range, { start: "2026-09-01", end: "2026-09-30" });
  assert.equal(parseDashboardSearchParams({ periodo: ["semana", "mes"] }, today).kind, "week");
});

test("parse: rango", () => {
  const bad1 = parseDashboardSearchParams({ periodo: "rango", desde: "2026-11-10", hasta: "2026-11-01" }, today);
  assert.equal(bad1.invalidRange, true);
  assert.equal(bad1.kind, "month");
  assert.deepEqual(bad1.range, { start: "2026-11-01", end: "2026-11-30" });
  const bad2 = parseDashboardSearchParams({ periodo: "rango", desde: "2026-01-01", hasta: "2027-01-02" }, today);
  assert.equal(bad2.invalidRange, true);
  const ok = parseDashboardSearchParams({ periodo: "rango", desde: "2026-11-01", hasta: "2026-11-10" }, today);
  assert.equal(ok.kind, "range");
  assert.equal(ok.referenceDate, "2026-11-10");
  assert.equal(ok.invalidRange, false);
});

test("parse: moneda", () => {
  assert.equal(parseDashboardSearchParams({ moneda: "EUR" }, today).currency, "EUR");
  assert.equal(parseDashboardSearchParams({ moneda: "clp" }, today).currency, null);
  assert.equal(parseDashboardSearchParams({ moneda: "EURO" }, today).currency, null);
});

test("dashboardHref", () => {
  assert.equal(
    dashboardHref(periodOf("month", "2026-11-07")),
    "/dashboard?periodo=mes&fecha=2026-11-07",
  );
  assert.equal(
    dashboardHref({
      ...periodOf("range", "", { start: "2026-11-01", end: "2026-11-10" }),
      currency: "EUR",
    }),
    "/dashboard?periodo=rango&desde=2026-11-01&hasta=2026-11-10&moneda=EUR",
  );
});

test("shiftedPeriod, switchKind, todayPeriod, isCurrentPeriod", () => {
  const nov = periodOf("month", today);
  const prev = shiftedPeriod(nov, -1, today);
  assert.equal(prev.referenceDate, "2026-10-01");
  assert.deepEqual(prev.range, { start: "2026-10-01", end: "2026-10-31" });
  const next = shiftedPeriod(prev, 1, today);
  assert.equal(next.referenceDate, today);

  const range = periodOf("range", "", { start: "2026-11-01", end: "2026-11-10" });
  assert.deepEqual(switchKind(nov, "range").range, nov.range);
  assert.deepEqual(switchKind(range, "range"), range);
  assert.equal(switchKind(nov, "week").kind, "week");

  assert.equal(todayPeriod("range", today).kind, "month");
  assert.equal(todayPeriod("week", today).kind, "week");

  assert.equal(isCurrentPeriod(nov, today), true);
  assert.equal(isCurrentPeriod(prev, today), false);
  assert.equal(isCurrentPeriod(range, today), false);
});

test("etiquetas es-CL", () => {
  assert.equal(formatDashboardPeriodLabel(periodOf("day", "2026-11-03")), "mar, 3 nov 2026");
  assert.equal(formatDashboardPeriodLabel(periodOf("month", "2026-11-07")), "noviembre 2026");
  assert.equal(formatDashboardPeriodLabel(periodOf("year", "2026-11-07")), "2026");
  const week = (start: string, end: string) => ({ kind: "week" as const, range: { start, end }, referenceDate: start });
  assert.equal(formatDashboardPeriodLabel(week("2026-11-02", "2026-11-08")), "2–8 nov 2026");
  assert.equal(formatDashboardPeriodLabel(week("2026-10-26", "2026-11-01")), "26 oct – 1 nov 2026");
  assert.equal(formatDashboardPeriodLabel(week("2026-12-28", "2027-01-03")), "28 dic 2026 – 3 ene 2027");
  assert.equal(
    formatDashboardPeriodLabel(periodOf("range", "", { start: "2026-11-05", end: "2026-11-05" })),
    "5 nov 2026",
  );
});
