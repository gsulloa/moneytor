import { test } from "node:test";
import assert from "node:assert/strict";
import { budgetStartsOn, periodFor, todayInTimeZone } from "./periods.ts";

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
