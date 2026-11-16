import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildBankImportPreview,
  buildBankImportWrite,
  chooseBankImportAccount,
  bankExternalAccount,
  planBankImport,
} from "./bank-import.ts";
import type { BankImportAccountRow } from "./bank-import.ts";
import { SAMPLE_ROWS, santanderSheet } from "./bank-formats/santander-es.fixture.ts";
import { santanderEs } from "./bank-formats/santander-es.ts";
import { addDaysIso } from "./import.ts";
import type { CategoryRef } from "./sync-engine/categorize.ts";
import type { ExistingTx } from "./sync-engine/engine.ts";

const san: BankImportAccountRow = {
  id: "san",
  name: "Banco Santander",
  type: "bank",
  currency: "EUR",
  archived: false,
  linked: false,
};
const wise: BankImportAccountRow = {
  id: "wise",
  name: "Wise EUR",
  type: "wallet",
  currency: "EUR",
  archived: false,
  linked: false,
};
const bch: BankImportAccountRow = {
  id: "bch",
  name: "Banco de Chile",
  type: "bank",
  currency: "CLP",
  archived: false,
  linked: false,
};
const accounts = [san, wise, bch];

const cat = (id: string, name: string, kind: "income" | "expense" = "expense"): CategoryRef => ({
  id,
  name,
  kind,
  archived: false,
});
const categories: CategoryRef[] = [
  cat("co", "Comida"),
  cat("tr", "Transporte"),
  cat("ic", "Impuestos y cotizaciones"),
  cat("vi", "Viajes"),
  cat("su", "Sueldo", "income"),
];

const parsedResult = santanderEs.parse(santanderSheet(SAMPLE_ROWS));
assert.ok(parsedResult.ok);
const parsed = parsedResult;
const byLine = (i: number) => parsed.movements[i];

function tx(over: Partial<ExistingTx>): ExistingTx {
  return {
    id: "t",
    accountId: "san",
    accountName: "Banco Santander",
    accountCurrency: "EUR",
    type: "expense",
    transferDirection: null,
    amountMinor: 0,
    occurredAt: "2026-11-01",
    externalId: null,
    source: null,
    note: null,
    createdByBankSync: false,
    ...over,
  };
}

const wiseLeg = tx({
  id: "a",
  type: "transfer",
  transferDirection: "in",
  amountMinor: 170000,
  occurredAt: addDaysIso(byLine(3).date, -1),
  externalId: "w-1:target",
  source: "bank-sync:wise",
  createdByBankSync: true,
});
const manual = tx({
  id: "b",
  amountMinor: 5000,
  occurredAt: addDaysIso(byLine(2).date, 2),
});
const convertible = (createdByBankSync: boolean) =>
  tx({
    id: "c",
    accountId: "wise",
    accountName: "Wise EUR",
    amountMinor: 2495,
    occurredAt: byLine(1).date,
    note: "TRANSFERENCIA A PERSONA",
    source: "bank-sync:wise",
    externalId: "w-2",
    createdByBankSync,
  });

function run(over: { windowTxs?: ExistingTx[]; keys?: Set<string> } = {}) {
  const { plan, warnings } = planBankImport({
    format: santanderEs,
    parsed,
    account: san,
    existingExternalKeys: over.keys ?? new Set(),
    windowTxs: over.windowTxs ?? [wiseLeg, manual, convertible(true)],
    categories,
    history: [],
  });
  const choice = { ok: true as const, account: san, via: "nombre" as const, warnings: [] };
  const preview = buildBankImportPreview({ format: santanderEs, parsed, choice, plan, warnings });
  return { plan, preview };
}

const row = (preview: ReturnType<typeof run>["preview"], i: number) =>
  preview.rows.find((r) => r.externalId === byLine(i).externalId)!;

test("adopta el abono puente de Wise sin escribir", () => {
  const { plan, preview } = run();
  const r = row(preview, 3);
  assert.equal(r.action, "link");
  assert.equal(r.adopted, true);
  assert.ok(!plan.links.some((l) => l.transactionId === "a"));
});

test("#113 Wise primero como ingreso suelto: el .xls lo adopta sin escribir", () => {
  const wiseIncome = { ...wiseLeg, id: "a2", type: "income" as const, transferDirection: null };
  const { plan, preview } = run({ windowTxs: [wiseIncome] });
  const r = row(preview, 3);
  assert.equal(r.action, "link");
  assert.equal(r.adopted, true);
  assert.ok(!plan.creates.some((c) => c.externalId === byLine(3).externalId));
  assert.ok(!plan.links.some((l) => l.transactionId === "a2"));
});

test("enlaza un manual y convierte la pata de Wise", () => {
  const { plan, preview } = run();
  const r = row(preview, 2);
  assert.equal(r.action, "link");
  assert.equal(r.adopted, false);
  assert.equal(plan.links[0].transactionId, "b");
  assert.equal(row(preview, 1).action, "transfer");
  assert.equal(plan.conversions.length, 1);
});

test("crea con categoría por regla o respaldo", () => {
  const { preview } = run();
  const irpf = row(preview, 0);
  assert.equal(irpf.action, "create");
  assert.equal(irpf.category?.name, "Impuestos y cotizaciones");
  assert.equal(irpf.category?.via, "regla");
  const kiosco = row(preview, 5);
  assert.equal(kiosco.action, "create");
  assert.equal(kiosco.category?.via, "respaldo");
});

test("ya existe por external_id", () => {
  const { preview } = run({ keys: new Set([`san|${byLine(0).externalId}`]) });
  assert.equal(row(preview, 0).action, "existing");
});

test("sin creado por bank-sync la contraparte va a revisar", () => {
  const { preview } = run({ windowTxs: [convertible(false)] });
  const r = row(preview, 1);
  assert.equal(r.action, "review");
  assert.match(r.reason, /no creó bank-sync/);
});

test("reimportación: todo existe salvo la adoptada y no hay escrituras", () => {
  // La adopción no escribe, así que la fila adoptada nunca queda en existingExternalKeys.
  const keys = new Set(
    parsed.movements.filter((_, i) => i !== 3).map((m) => `san|${m.externalId}`),
  );
  const { preview } = run({ keys });
  for (let i = 0; i < parsed.movements.length; i++) {
    const r = row(preview, i);
    if (i === 3) {
      assert.equal(r.action, "link");
      assert.equal(r.adopted, true);
    } else {
      assert.equal(r.action, "existing");
    }
  }
  assert.deepEqual(preview.writes, { creates: 0, links: 0, conversions: 0 });
});

test("chooseBankImportAccount", () => {
  const external = bankExternalAccount(santanderEs, parsed.account);
  const linked = chooseBankImportAccount({
    accounts: [{ ...san, linked: true }, wise, bch],
    external,
    requestedId: null,
  });
  assert.ok(linked.ok);
  assert.equal(linked.via, "enlace");
  const byName = chooseBankImportAccount({ accounts, external, requestedId: null });
  assert.ok(byName.ok);
  assert.equal(byName.via, "nombre");
  assert.equal(byName.account?.id, "san");
  const wrongCurrency = chooseBankImportAccount({ accounts, external, requestedId: "bch" });
  assert.ok(!wrongCurrency.ok);
  assert.match(wrongCurrency.error, /es en CLP y el archivo está en EUR/);
  const missing = chooseBankImportAccount({ accounts, external, requestedId: "nope" });
  assert.ok(!missing.ok);
  assert.equal(missing.error, "Esa cuenta no existe o está archivada.");
  const cash = chooseBankImportAccount({
    accounts: [{ ...san, id: "cash", name: "Efectivo", type: "cash" }],
    external,
    requestedId: null,
  });
  assert.ok(cash.ok);
  assert.equal(cash.account, null);
});

let idSeq = 0;
const newId = () => `new-${++idSeq}`;

test("buildBankImportWrite: override válido e inválido", () => {
  const { plan } = run();
  const irpf = byLine(0).externalId;
  const ok = buildBankImportWrite({
    plan,
    overrides: [{ externalId: irpf, categoryId: "vi" }],
    categories,
    newId,
  });
  assert.ok(ok.ok);
  assert.equal(ok.write.creates.find((c) => c.external_id === irpf)?.category_id, "vi");
  const bad = buildBankImportWrite({
    plan,
    overrides: [{ externalId: irpf, categoryId: "su" }],
    categories,
    newId,
  });
  assert.ok(!bad.ok);
  assert.match(bad.error, /ya no está disponible/);
});

test("buildBankImportWrite: crea Por categorizar si falta, falla si está archivada", () => {
  const { plan } = run();
  const r = buildBankImportWrite({ plan, overrides: [], categories, newId });
  assert.ok(r.ok);
  assert.equal(r.write.newCategories.length, 1);
  const fallback = r.write.newCategories[0];
  assert.equal(fallback.kind, "expense");
  assert.ok(r.write.creates.some((c) => c.new_category && c.category_id === fallback.id));
  assert.equal(r.write.rowCount, r.write.creates.length + r.write.conversions.length);
  assert.equal(r.write.conversions[0].new_direction, "in");
  assert.equal(r.write.conversions[0].type, "expense");

  const archived = buildBankImportWrite({
    plan,
    overrides: [],
    categories: [...categories, { ...cat("pc", "Por categorizar"), archived: true }],
    newId,
  });
  assert.ok(!archived.ok);
  assert.match(archived.error, /archivada/);

  const existing = buildBankImportWrite({
    plan,
    overrides: [],
    categories: [...categories, cat("pc", "Por categorizar")],
    newId,
  });
  assert.ok(existing.ok);
  assert.equal(existing.write.newCategories.length, 0);
  assert.ok(existing.write.creates.some((c) => c.category_id === "pc" && !c.new_category));
});
