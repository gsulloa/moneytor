import assert from "node:assert/strict";
import { test } from "node:test";
import { billingOptionsMessages, pickBillingSelect, waitForBillingOptions } from "./cmr-billing.ts";
import type { BillingSelect, CmrSelectRead } from "./cmr-billing.ts";
import { pickBillingDates } from "./parse.ts";

// 19/12/2025 ... 19/11/2026 (fechas inventadas)
const allDates = (): string[] =>
  Array.from({ length: 12 }, (_, i) => {
    const m = ((11 + i) % 12) + 1;
    return `19/${String(m).padStart(2, "0")}/${m === 12 ? 2025 : 2026}`;
  });
const sel = (dates: string[], index = 0): BillingSelect => ({ index, dates, specific: true });

function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => void (t += ms), time: () => t };
}
function reads(seq: Array<BillingSelect | null | Error>) {
  let i = 0;
  return async () => {
    const v = seq[Math.min(i++, seq.length - 1)];
    if (v instanceof Error) throw v;
    return v;
  };
}
const base = { minOptions: 2, stableMs: 1_500, timeoutMs: 15_000, everyMs: 500 };

test("pickBillingSelect prefiere dateControl aunque otro tenga más fechas", () => {
  const a: CmrSelectRead = { index: 0, options: ["Seleccione", ...allDates()], selected: "", dateControl: false };
  const b: CmrSelectRead = { index: 1, options: ["19/11/2026", "19/10/2026"], selected: "", dateControl: true };
  assert.deepEqual(pickBillingSelect([a, b]), { index: 1, dates: ["19/11/2026", "19/10/2026"], specific: true });
});

test("pickBillingSelect sin dateControl elige el de más fechas y descarta no-fechas", () => {
  const a: CmrSelectRead = { index: 0, options: ["Seleccione", "19/11/2026"], selected: "", dateControl: false };
  const b: CmrSelectRead = {
    index: 1,
    options: ["Seleccione", "19/11/2026", "19/10/2026"],
    selected: "",
    dateControl: false,
  };
  const r = pickBillingSelect([a, b]);
  assert.equal(r?.index, 1);
  assert.equal(r?.specific, false);
  assert.deepEqual(r?.dates, ["19/11/2026", "19/10/2026"]);
});

test("pickBillingSelect sin fechas -> null", () => {
  assert.equal(pickBillingSelect([]), null);
  assert.equal(pickBillingSelect([{ index: 0, options: ["Seleccione"], selected: "", dateControl: true }]), null);
});

test("opciones que llegan tarde: espera a la lista completa", async () => {
  const c = clock();
  const one = sel(["19/11/2026"]);
  const r = await waitForBillingOptions({ ...base, ...c, read: reads([one, one, one, one, sel(allDates())]) });
  assert.equal(r.select?.dates.length, 12);
  assert.equal(r.stable, true);
  assert.ok(c.time() >= 2_000 + 1_500);
});

test("12 constantes desde el inicio: estable en 1500 ms", async () => {
  const c = clock();
  const r = await waitForBillingOptions({ ...base, ...c, read: reads([sel(allDates())]) });
  assert.equal(r.stable, true);
  assert.equal(r.waitedMs, 1_500);
});

test("crece 1 -> 3 -> 12", async () => {
  const c = clock();
  const d = allDates();
  const r = await waitForBillingOptions({
    ...base,
    ...c,
    read: reads([sel(d.slice(0, 1)), sel(d.slice(0, 3)), sel(d)]),
  });
  assert.equal(r.select?.dates.length, 12);
  assert.equal(r.stable, true);
});

test("siempre 1 fecha: no estable, avisa", async () => {
  const c = clock();
  const r = await waitForBillingOptions({ ...base, ...c, read: reads([sel(["19/11/2026"])]) });
  assert.equal(r.select?.dates.length, 1);
  assert.equal(r.stable, false);
  assert.ok(r.waitedMs >= 15_000);
  assert.ok(billingOptionsMessages(r).some((m) => m.level === "warn" && m.text.includes("solo 1 fecha")));
});

test("null y errores antes de las fechas se ignoran", async () => {
  const c = clock();
  const r = await waitForBillingOptions({
    ...base,
    ...c,
    read: reads([null, new Error("navegando"), sel(allDates())]),
  });
  assert.equal(r.select?.dates.length, 12);
  assert.equal(r.stable, true);
});

test("nunca hay lectura: null y aviso", async () => {
  const c = clock();
  const r = await waitForBillingOptions({ ...base, ...c, read: reads([null]) });
  assert.equal(r.select, null);
  const m = billingOptionsMessages(r);
  assert.equal(m[0].level, "warn");
  assert.ok(m[0].text.includes("no mostró fechas de facturación"));
});

test("cambia sin parar: no estable", async () => {
  const c = clock();
  let n = 0;
  const read = async () => sel(["19/11/2026", `${String((n++ % 28) + 1).padStart(2, "0")}/01/2026`]);
  const r = await waitForBillingOptions({ ...base, ...c, read });
  assert.equal(r.stable, false);
  assert.ok(billingOptionsMessages(r).some((m) => m.text.includes("no terminó de estabilizarse")));
});

test("regresión de la issue: con 12 fechas se eligen 3 estados de cuenta", async () => {
  const c = clock();
  const r = await waitForBillingOptions({ ...base, ...c, read: reads([sel(["19/11/2026"]), sel(allDates())]) });
  assert.deepEqual(pickBillingDates(r.select?.dates ?? [], { from: "2026-09-15", to: "2026-10-20" }), [
    "19/09/2026",
    "19/10/2026",
    "19/11/2026",
  ]);
});
