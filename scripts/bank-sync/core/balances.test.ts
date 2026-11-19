import assert from "node:assert/strict";
import { test } from "node:test";
import {
  balanceDiffFingerprints,
  planBalanceSnapshots,
  readProviderBalances,
  renderBalanceSnapshots,
  type ComparedSnapshot,
} from "./balances.ts";
import type { LinkedAccount } from "./engine.ts";
import type { ProviderBalance } from "./provider.ts";

const B = (n: number) => BigInt(n);
const TODAY = "2026-11-16";

function linked(ref: string, id: string, name: string, currency = "CLP"): LinkedAccount {
  return {
    externalRef: ref,
    accountId: id,
    accountName: name,
    currency,
    external: { ref, name, kind: "checking", currency: currency as "CLP" },
  };
}
const LINKED = [linked("cc:1", "A1", "Cuenta corriente"), linked("cmr:1", "A2", "CMR")];
const range = (to: string) => ({ from: "2026-11-01", to });
const bal = (ref: string, n: number, asOf?: string): ProviderBalance => ({
  ref,
  asOf,
  report: { kind: "balance", balanceMinor: B(n) },
});

test("plan: omite refs sin enlace en silencio", () => {
  const r = planBalanceSnapshots({
    balances: [bal("cc:1", 1000), bal("otra:9", 5)],
    linked: LINKED,
    range: range(TODAY),
    today: TODAY,
  });
  assert.equal(r.snapshots.length, 1);
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(r.snapshots[0], {
    accountId: "A1",
    accountName: "Cuenta corriente",
    currency: "CLP",
    externalRef: "cc:1",
    asOf: TODAY,
    balanceMinor: B(1000),
  });
});

test("plan: tarjeta usa el signo de moneytor", () => {
  const r = planBalanceSnapshots({
    balances: [{ ref: "cmr:1", report: { kind: "card", usedMinor: B(150000) } }],
    linked: LINKED,
    range: range(TODAY),
    today: TODAY,
  });
  assert.equal(r.snapshots[0].balanceMinor, B(-150000));
});

test("plan: sin fecha y --to distinto de hoy se omite con un solo aviso", () => {
  const r = planBalanceSnapshots({
    balances: [bal("cc:1", 1000), { ref: "cmr:1", report: { kind: "card", usedMinor: B(1) } }],
    linked: LINKED,
    range: range("2026-11-10"),
    today: TODAY,
  });
  assert.equal(r.snapshots.length, 0);
  assert.equal(r.skipped.length, 1);
});

test("plan: con fecha informada se acepta aunque --to sea pasado; futura o inválida no", () => {
  const ok = planBalanceSnapshots({
    balances: [bal("cc:1", 1000, "2026-11-10")],
    linked: LINKED,
    range: range("2026-11-10"),
    today: TODAY,
  });
  assert.equal(ok.snapshots[0].asOf, "2026-11-10");
  const future = planBalanceSnapshots({
    balances: [bal("cc:1", 1000, "2026-11-17"), bal("cmr:1", 5, "2026-13-40")],
    linked: LINKED,
    range: range(TODAY),
    today: TODAY,
  });
  assert.equal(future.snapshots.length, 0);
  assert.equal(future.skipped.length, 2);
});

test("plan: ref repetido usa el primero", () => {
  const r = planBalanceSnapshots({
    balances: [bal("cc:1", 1000), bal("cc:1", 2000)],
    linked: LINKED,
    range: range(TODAY),
    today: TODAY,
  });
  assert.equal(r.snapshots.length, 1);
  assert.equal(r.snapshots[0].balanceMinor, B(1000));
  assert.equal(r.skipped.length, 1);
});

test("plan: monto fuera del rango seguro se omite", () => {
  const r = planBalanceSnapshots({
    balances: [bal("cc:1", 0)].map((b) => ({
      ...b,
      report: { kind: "balance" as const, balanceMinor: BigInt("9007199254740993") },
    })),
    linked: LINKED,
    range: range(TODAY),
    today: TODAY,
  });
  assert.equal(r.snapshots.length, 0);
  assert.equal(r.skipped.length, 1);
});

const compared = (over: Partial<ComparedSnapshot> = {}): ComparedSnapshot => ({
  accountId: "A1",
  accountName: "Cuenta corriente",
  currency: "CLP",
  externalRef: "cc:1",
  asOf: TODAY,
  balanceMinor: B(990000),
  appMinor: B(1000000),
  diffMinor: B(10000),
  ...over,
});

test("render: vacío, sin comparar y comparado con AVISO", () => {
  assert.equal(renderBalanceSnapshots([], { compared: false }), "");
  const plain = renderBalanceSnapshots([compared()], { compared: false });
  assert.match(plain, /Saldos informados por el banco:/);
  assert.match(plain, /Cuenta corriente: \$990\.000 al 16-11/);
  assert.doesNotMatch(plain, /App:/);
  const full = renderBalanceSnapshots([compared()], { compared: true });
  assert.match(full, /AVISO Cuenta corriente: \$990\.000 al 16-11 · App: \$1\.000\.000 · Diferencia \+\$10\.000/);
  const ok = renderBalanceSnapshots([compared({ diffMinor: B(0) })], { compared: true });
  assert.doesNotMatch(ok, /AVISO/);
});

test("huellas: solo diferencias, estables, ordenadas y únicas; sin fecha", () => {
  const a = balanceDiffFingerprints("falabella", [compared(), compared({ diffMinor: B(0), externalRef: "x" })]);
  assert.equal(a.length, 1);
  assert.match(a[0], /^[0-9a-f]{16}$/);
  const b = balanceDiffFingerprints("falabella", [compared({ asOf: "2026-11-20" })]);
  assert.deepEqual(a, b);
  const c = balanceDiffFingerprints("falabella", [compared({ diffMinor: B(5) })]);
  assert.notDeepEqual(a, c);
  const d = balanceDiffFingerprints("falabella", [compared(), compared()]);
  assert.equal(d.length, 1);
});

test("readProviderBalances: un lector que lanza avisa y devuelve [] sin propagar", () => {
  const warnings: string[] = [];
  const boom = {
    label: "Banco Falso",
    balances: (): readonly ProviderBalance[] => {
      throw new SyntaxError("token=secreto");
    },
  };
  assert.deepEqual(readProviderBalances(boom, (m) => warnings.push(m)), []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Banco Falso/);
  assert.doesNotMatch(warnings[0], /secreto/);
});

test("readProviderBalances: sin lector o con lector sano", () => {
  const warnings: string[] = [];
  assert.deepEqual(readProviderBalances({ label: "X" }, (m) => warnings.push(m)), []);
  const ok = { label: "X", balances: () => [bal("cc:1", 5)] };
  assert.equal(readProviderBalances(ok, (m) => warnings.push(m)).length, 1);
  assert.deepEqual(warnings, []);
});
