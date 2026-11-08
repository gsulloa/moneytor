import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExternalAccount } from "./provider.ts";
import { hasTransferHint, merchantKey, suggestAccount } from "./text.ts";
import type { AccountForSuggestion } from "./text.ts";

test("merchantKey descarta tokens con dígitos y símbolos", () => {
  assert.equal(merchantKey("UBER TRIP 4471"), "UBER TRIP");
  assert.equal(merchantKey("Compra Jumbo Las Condes 0012345"), "COMPRA JUMBO LAS CONDES");
  assert.equal(merchantKey("COMPRA FALABELLA.COM CUOTA 2/6"), "COMPRA FALABELLA COM CUOTA");
  assert.equal(merchantKey("Café Ñuñoa"), "CAFE NUNOA");
  assert.equal(merchantKey("123 456"), null);
});

test("hasTransferHint reconoce glosas de pagos y traspasos", () => {
  for (const d of [
    "PAGO TARJETA CMR",
    "PAGO RECIBIDO GRACIAS",
    "Traspaso a cuenta",
    "TRANSFERENCIA A 12.345.678-9",
    "WISE EUROPE",
  ]) {
    assert.equal(hasTransferHint(d), true, d);
  }
  for (const d of ["UBER TRIP", "JUMBO"]) assert.equal(hasTransferHint(d), false, d);
});

const ext = (over: Partial<ExternalAccount>): ExternalAccount => ({
  ref: "cc-1",
  name: "Cuenta Corriente",
  kind: "checking",
  currency: "CLP",
  ...over,
});
const acc = (over: Partial<AccountForSuggestion>): AccountForSuggestion => ({
  id: "a",
  name: "X",
  type: "bank",
  currency: "CLP",
  archived: false,
  ...over,
});

test("suggestAccount exige la misma moneda y prefiere tipo y tokens", () => {
  const accounts = [
    acc({ id: "1", name: "Efectivo", type: "cash" }),
    acc({ id: "2", name: "Banco", type: "bank" }),
    acc({ id: "3", name: "Cuenta Corriente Falabella", type: "bank" }),
    acc({ id: "4", name: "Cuenta Corriente USD", type: "bank", currency: "USD" }),
  ];
  assert.equal(suggestAccount(ext({}), accounts)?.id, "3");
  assert.equal(suggestAccount(ext({ currency: "USD" }), accounts)?.id, "4");
  assert.equal(suggestAccount(ext({ currency: "EUR" }), accounts), null);
});

test("suggestAccount ignora archivadas y desempata por nombre", () => {
  const accounts = [
    acc({ id: "1", name: "Cuenta Corriente", archived: true }),
    acc({ id: "2", name: "B banco" }),
    acc({ id: "3", name: "A banco" }),
  ];
  assert.equal(suggestAccount(ext({ name: "Otra" }), accounts)?.id, "3");
  assert.equal(suggestAccount(ext({}), [acc({ archived: true })]), null);
  const card = [acc({ id: "1", name: "Visa", type: "credit_card" }), acc({ id: "2", name: "Zeta" })];
  assert.equal(suggestAccount(ext({ kind: "credit_card", name: "Tarjeta" }), card)?.id, "1");
});

test("suggestAccount no sugiere cuentas de otro tipo", () => {
  const card = ext({ kind: "credit_card", name: "Tarjeta" });
  assert.equal(suggestAccount(card, [acc({ id: "1", name: "Banco", type: "bank" })]), null);
});

test("suggestAccount excluye las cuentas ya enlazadas (takenAccountIds)", () => {
  const only = [acc({ id: "1", name: "Banco" })];
  assert.equal(suggestAccount(ext({}), only, { takenAccountIds: new Set(["1"]) }), null);
  const two = [...only, acc({ id: "2", name: "Otro banco" })];
  assert.equal(suggestAccount(ext({}), two, { takenAccountIds: new Set(["1"]) })?.id, "2");
});
