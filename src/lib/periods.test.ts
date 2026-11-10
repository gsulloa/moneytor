import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addDays,
  budgetStartsOn,
  customRange,
  dayRange,
  lastMonthKeys,
  monthsBackStart,
  periodFor,
  rangeDays,
  rangeFor,
  shiftPeriod,
  todayInTimeZone,
  yearRange,
} from "./periods.ts";

test("periodFor weekly: semana lunes a domingo", () => {
  const w = { start: "2026-11-02", end: "2026-11-08" };
  assert.deepEqual(periodFor("2026-11-02", "weekly"), w); // lunes
  assert.deepEqual(periodFor("2026-11-08", "weekly"), w); // domingo
  assert.deepEqual(periodFor("2026-11-07", "weekly"), w); // sábado
  assert.deepEqual(periodFor("2026-11-01", "weekly"), { start: "2026-10-26", end: "2026-11-01" });
  assert.deepEqual(periodFor("2026-12-31", "weekly"), { start: "2026-12-28", end: "2027-01-03" });
});

test("periodFor monthly: mes calendario", () => {
  assert.deepEqual(periodFor("2026-11-01", "monthly"), { start: "2026-11-01", end: "2026-11-30" });
  assert.deepEqual(periodFor("2026-12-31", "monthly"), { start: "2026-12-01", end: "2026-12-31" });
  assert.deepEqual(periodFor("2026-02-15", "monthly"), { start: "2026-02-01", end: "2026-02-28" });
  assert.deepEqual(periodFor("2028-02-10", "monthly"), { start: "2028-02-01", end: "2028-02-29" });
});

test("todayInTimeZone respeta la zona horaria", () => {
  assert.equal(todayInTimeZone("Europe/Madrid", new Date("2026-11-07T23:30:00Z")), "2026-11-08");
  assert.equal(todayInTimeZone("Europe/Madrid", new Date("2026-11-07T22:59:00Z")), "2026-11-07");
  assert.equal(todayInTimeZone("Europe/Madrid", new Date("2026-07-01T22:30:00Z")), "2026-07-02");
  assert.equal(todayInTimeZone("America/Santiago", new Date("2026-11-07T02:00:00Z")), "2026-11-06");
});

test("budgetStartsOn: hoy salvo que se mire un periodo pasado", () => {
  const today = "2026-11-07"; // sábado
  assert.equal(budgetStartsOn(today, null, "monthly"), today);
  assert.equal(budgetStartsOn(today, today, "weekly"), today);
  assert.equal(budgetStartsOn(today, "2026-12-15", "monthly"), today); // futuro => hoy
  assert.equal(budgetStartsOn(today, "2026-09-20", "monthly"), "2026-09-01");
  assert.equal(budgetStartsOn(today, "2026-09-20", "weekly"), "2026-09-14"); // lunes
  assert.equal(budgetStartsOn(today, "2026-11-03", "monthly"), "2026-11-01"); // mismo mes, antes de hoy
  assert.equal(budgetStartsOn(today, "2026-11-03", "weekly"), "2026-11-02");
});

test("dayRange y yearRange", () => {
  assert.deepEqual(dayRange("2026-11-07"), { start: "2026-11-07", end: "2026-11-07" });
  assert.deepEqual(yearRange("2026-11-07"), { start: "2026-01-01", end: "2026-12-31" });
  assert.equal(yearRange("2028-02-29").end, "2028-12-31");
});

test("rangeFor por tipo", () => {
  assert.deepEqual(rangeFor("week", "2027-01-01"), { start: "2026-12-28", end: "2027-01-03" });
  assert.deepEqual(rangeFor("week", "2026-11-08"), { start: "2026-11-02", end: "2026-11-08" });
  assert.deepEqual(rangeFor("month", "2028-02-10"), { start: "2028-02-01", end: "2028-02-29" });
  assert.deepEqual(rangeFor("day", "2026-11-07"), { start: "2026-11-07", end: "2026-11-07" });
  assert.deepEqual(rangeFor("year", "2026-11-07"), { start: "2026-01-01", end: "2026-12-31" });
});

test("addDays cruza mes, año y bisiestos", () => {
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2028-03-01", -1), "2028-02-29");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
});

test("rangeDays incluye ambos extremos", () => {
  assert.equal(rangeDays({ start: "2026-11-01", end: "2026-11-01" }), 1);
  assert.equal(rangeDays({ start: "2028-01-01", end: "2028-12-31" }), 366);
});

test("customRange valida orden y máximo de días", () => {
  assert.equal(customRange("2026-11-10", "2026-11-01"), null);
  assert.deepEqual(customRange("2026-11-01", "2026-11-01"), { start: "2026-11-01", end: "2026-11-01" });
  assert.deepEqual(customRange("2026-01-01", "2027-01-01"), { start: "2026-01-01", end: "2027-01-01" });
  assert.equal(customRange("2026-01-01", "2027-01-02"), null);
});

test("shiftPeriod por tipo", () => {
  assert.deepEqual(shiftPeriod(dayRange("2026-12-31"), "day", 1), dayRange("2027-01-01"));
  assert.deepEqual(shiftPeriod(dayRange("2026-03-01"), "day", -1), dayRange("2026-02-28"));
  const w = { start: "2026-12-28", end: "2027-01-03" };
  assert.deepEqual(shiftPeriod(w, "week", 1), { start: "2027-01-04", end: "2027-01-10" });
  assert.deepEqual(shiftPeriod(w, "week", -1), { start: "2026-12-21", end: "2026-12-27" });
  assert.deepEqual(shiftPeriod({ start: "2026-01-01", end: "2026-01-31" }, "month", -1), {
    start: "2025-12-01",
    end: "2025-12-31",
  });
  assert.deepEqual(shiftPeriod({ start: "2026-12-01", end: "2026-12-31" }, "month", 1), {
    start: "2027-01-01",
    end: "2027-01-31",
  });
  assert.deepEqual(shiftPeriod({ start: "2028-01-01", end: "2028-01-31" }, "month", 1), {
    start: "2028-02-01",
    end: "2028-02-29",
  });
  assert.deepEqual(shiftPeriod({ start: "2026-01-01", end: "2026-12-31" }, "year", -1), {
    start: "2025-01-01",
    end: "2025-12-31",
  });
  const r = { start: "2026-11-01", end: "2026-11-10" };
  assert.deepEqual(shiftPeriod(r, "range", 1), { start: "2026-11-11", end: "2026-11-20" });
  assert.deepEqual(shiftPeriod(r, "range", -1), { start: "2026-10-22", end: "2026-10-31" });
});

test("monthsBackStart: día 1 del mes N-1 meses atrás", () => {
  assert.equal(monthsBackStart("2026-11-10", 12), "2025-12-01");
  assert.equal(monthsBackStart("2026-01-31", 12), "2025-02-01");
  assert.equal(monthsBackStart("2026-03-15", 1), "2026-03-01");
});

test("lastMonthKeys: del más nuevo al más viejo, con borde de año", () => {
  const keys = lastMonthKeys("2026-01-15", 12);
  assert.equal(keys.length, 12);
  assert.equal(keys[0], "2026-01");
  assert.equal(keys[1], "2025-12");
  assert.equal(keys[11], "2025-02");
  assert.equal(lastMonthKeys("2026-11-10", 12)[11], monthsBackStart("2026-11-10", 12).slice(0, 7));
});
