import assert from "node:assert/strict";
import { test } from "node:test";
import { describeNextRun, formatTime, nextRunAfter, parseTimes } from "./times.ts";

test("parseTimes: válidos, dedup y orden", () => {
  assert.deepEqual(parseTimes("09:30,21:00"), {
    ok: true,
    times: [
      { hour: 9, minute: 30 },
      { hour: 21, minute: 0 },
    ],
  });
  assert.deepEqual(parseTimes(" 21:00 , 9:30 ,21:00"), {
    ok: true,
    times: [
      { hour: 9, minute: 30 },
      { hour: 21, minute: 0 },
    ],
  });
});

test("parseTimes: errores", () => {
  for (const bad of ["24:00", "9:60", "abc"]) {
    const r = parseTimes(bad);
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, /Horario inválido/);
  }
  assert.equal(parseTimes("").ok, false);
  assert.equal(parseTimes("01:00,02:00,03:00,04:00,05:00").ok, false);
  assert.equal(parseTimes("01:00,02:00,03:00,04:00").ok, true);
});

test("formatTime / nextRunAfter / describeNextRun", () => {
  const times = [
    { hour: 9, minute: 30 },
    { hour: 21, minute: 0 },
  ];
  assert.equal(formatTime(times[0]), "09:30");
  assert.deepEqual(nextRunAfter(times, { hour: 8, minute: 0 }), { time: times[0], tomorrow: false });
  assert.deepEqual(nextRunAfter(times, { hour: 9, minute: 30 }), { time: times[1], tomorrow: false });
  assert.deepEqual(nextRunAfter(times, { hour: 22, minute: 0 }), { time: times[0], tomorrow: true });
  assert.equal(describeNextRun(times, { hour: 22, minute: 0 }), "mañana a las 09:30");
  assert.equal(describeNextRun(times, { hour: 8, minute: 0 }), "hoy a las 09:30");
});
