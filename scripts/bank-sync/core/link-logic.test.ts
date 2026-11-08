import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildLinkOptions,
  defaultNewAccount,
  describeOption,
  isExplicitYes,
  linkWarningMessages,
  parseNewAccountInput,
} from "./link-logic.ts";
import type { ExternalAccount } from "./provider.ts";
import type { AccountForSuggestion } from "./text.ts";

const card = (over: Partial<ExternalAccount> = {}): ExternalAccount => ({
  ref: "cmr-1",
  name: "Tarjeta CMR",
  kind: "credit_card",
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

test("buildLinkOptions ordena sugerida, mismo tipo y otro tipo; excluye otra moneda y archivadas", () => {
  const accounts = [
    acc({ id: "b", name: "Banco Chile", type: "bank" }),
    acc({ id: "v", name: "Visa", type: "credit_card" }),
    acc({ id: "u", name: "Visa USD", type: "credit_card", currency: "USD" }),
    acc({ id: "z", name: "Archivada", type: "credit_card", archived: true }),
  ];
  const options = buildLinkOptions({
    external: card(),
    providerId: "falabella",
    accounts,
    links: [],
  });
  assert.deepEqual(
    options.map((o) => [o.account.id, o.suggested]),
    [
      ["v", true],
      ["b", false],
    ],
  );
});

test("sin cuenta del mismo tipo no hay sugerida y se marca otro tipo", () => {
  const options = buildLinkOptions({
    external: card(),
    providerId: "falabella",
    accounts: [acc({ id: "b", name: "Banco Chile" })],
    links: [],
  });
  assert.equal(options.length, 1);
  assert.equal(options[0].suggested, false);
  const text = describeOption(options[0]);
  assert.match(text, /otro tipo/);
  assert.doesNotMatch(text, /sugerida/);
});

test("una cuenta ya enlazada a otra cuenta externa advierte y no se sugiere", () => {
  const accounts = [acc({ id: "v", name: "Visa", type: "credit_card" })];
  const links = [{ provider: "falabella", externalRef: "cc:1234", accountId: "v" }];
  const [o] = buildLinkOptions({ external: card(), providerId: "falabella", accounts, links });
  assert.equal(o.suggested, false);
  assert.equal(o.warnings.some((w) => w.kind === "already_linked"), true);
  assert.match(describeOption(o), /ya enlazada a falabella cc:1234/);

  // El propio enlace (providerId, ref) no genera advertencia.
  const own = [{ provider: "falabella", externalRef: "cmr-1", accountId: "v" }];
  const [mine] = buildLinkOptions({ external: card(), providerId: "falabella", accounts, links: own });
  assert.deepEqual(mine.warnings, []);
  assert.equal(mine.suggested, true);
});

test("linkWarningMessages cierra con el aviso de transferencias", () => {
  const [o] = buildLinkOptions({
    external: card(),
    providerId: "falabella",
    accounts: [acc({ id: "b", name: "Banco Chile" })],
    links: [],
  });
  const lines = linkWarningMessages(o, card());
  assert.ok(lines.length >= 2);
  assert.equal(lines.at(-1), "Las transferencias entre estas cuentas no se van a detectar.");
});

test("defaultNewAccount", () => {
  const nac = defaultNewAccount(
    card({ name: "Banco de Chile Visa Infinite ****4749 (nacional)" }),
  );
  assert.deepEqual(nac, {
    name: "Banco de Chile Visa Infinite ****4749 (nacional)",
    type: "credit_card",
    currency: "CLP",
  });
  const usd = defaultNewAccount(
    card({ name: "Banco de Chile Visa Infinite ****4749 (internacional)", currency: "USD" }),
  );
  assert.ok(usd?.name.endsWith(" USD"));
  const wise = defaultNewAccount(card({ name: "Wise USD", kind: "wallet", currency: "USD" }));
  assert.equal(wise?.name, "Wise USD");
  assert.equal(wise?.type, "wallet");
  assert.equal(defaultNewAccount(card({ currency: "JPY" })), null);
  assert.equal(defaultNewAccount(card({ name: "A".repeat(80) }))?.name.length, 60);
});

test("parseNewAccountInput", () => {
  const base = { name: "Tarjeta", type: "credit_card", currency: "CLP", initialBalance: "" };
  const ok = parseNewAccountInput(base);
  assert.equal(ok.ok && ok.input.initialBalanceMinor, 0);
  const neg = parseNewAccountInput({ ...base, initialBalance: "-1.000" });
  assert.equal(neg.ok && neg.input.initialBalanceMinor, -1000);
  const usd = parseNewAccountInput({ ...base, currency: "USD", initialBalance: "10,5" });
  assert.equal(usd.ok && usd.input.initialBalanceMinor, 1050);
  const noName = parseNewAccountInput({ ...base, name: "  " });
  assert.equal(!noName.ok && typeof noName.errors.name, "string");
  const badType = parseNewAccountInput({ ...base, type: "foo" });
  assert.equal(!badType.ok && typeof badType.errors.type, "string");
  const badBalance = parseNewAccountInput({ ...base, initialBalance: "abc" });
  assert.equal(!badBalance.ok && typeof badBalance.errors.initialBalance, "string");
});

test("isExplicitYes", () => {
  for (const a of ["s", "Sí", " si ", "SI"]) assert.equal(isExplicitYes(a), true, a);
  for (const a of ["", "n", "yes", "ok"]) assert.equal(isExplicitYes(a), false, a);
});
