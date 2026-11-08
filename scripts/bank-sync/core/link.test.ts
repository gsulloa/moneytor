import assert from "node:assert/strict";
import { test } from "node:test";
import { promptAccountLinks } from "./link.ts";
import type { CurrentLink, LinkDecision } from "./link.ts";
import type { ExternalAccount, Logger } from "./provider.ts";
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

function run(
  answers: string[],
  over: {
    externals?: ExternalAccount[];
    accounts?: AccountForSuggestion[];
    current?: Map<string, CurrentLink>;
  } = {},
): Promise<{ decisions: LinkDecision[]; output: string[]; questions: string[] }> {
  const queue = [...answers];
  const output: string[] = [];
  const questions: string[] = [];
  const log: Logger = {
    info: (m) => output.push(m),
    warn: (m) => output.push(m),
    error: (m) => output.push(m),
    debug: () => undefined,
  };
  return promptAccountLinks({
    providerId: "falabella",
    externals: over.externals ?? [card()],
    current: over.current ?? new Map(),
    accounts: over.accounts ?? [acc({ id: "bank", name: "Banco Chile" })],
    links: [],
    ask: async (q) => {
      questions.push(q);
      const next = queue.shift();
      if (next === undefined) throw new Error(`sin respuesta para: ${q}`);
      return next;
    },
    log,
  }).then((decisions) => ({ decisions, output, questions }));
}

test("tarjeta con solo una cuenta bank: nunca sugerida; rechazar no enlaza", async () => {
  const r = await run(["1", "", "0"]);
  assert.deepEqual(r.decisions, []);
  assert.ok(r.output.every((l) => !l.includes("(sugerida)")));
  assert.ok(r.output.some((l) => l.includes("Las transferencias entre estas cuentas no se van a detectar.")));
});

test("tarjeta con cuenta bank: confirmar con s enlaza", async () => {
  const r = await run(["1", "s"]);
  assert.deepEqual(r.decisions, [{ kind: "link", externalRef: "cmr-1", accountId: "bank" }]);
});

test("crear cuenta nueva con los valores por defecto", async () => {
  const r = await run(["c", "", "", "", "s"], {
    externals: [card({ currency: "USD", name: "Visa Infinite" })],
    accounts: [],
  });
  assert.deepEqual(r.decisions, [
    {
      kind: "create",
      externalRef: "cmr-1",
      input: {
        name: "Visa Infinite USD",
        type: "credit_card",
        currency: "USD",
        initialBalanceMinor: 0,
      },
    },
  ]);
});

test("crear con saldo inválido y luego válido", async () => {
  const r = await run(["c", "", "", "abc", "10.000", "s"], { accounts: [] });
  assert.equal(r.decisions.length, 1);
  const d = r.decisions[0];
  assert.equal(d.kind === "create" && d.input.initialBalanceMinor, 10000);
});

test("crear y no confirmar no deja decisiones", async () => {
  const r = await run(["c", "", "", "", "", "0"], { accounts: [] });
  assert.deepEqual(r.decisions, []);
  assert.ok(r.output.some((l) => l.includes("No se creó la cuenta.")));
});

test("relink: muestra el enlace actual, mantiene con Enter o cambia", async () => {
  const accounts = [
    acc({ id: "bank", name: "Banco Chile" }),
    acc({ id: "visa", name: "Visa", type: "credit_card" }),
  ];
  const current = new Map([["cmr-1", { accountId: "bank", accountName: "Banco Chile", note: null }]]);
  const keep = await run([""], { accounts, current });
  assert.deepEqual(keep.decisions, []);
  assert.ok(keep.output.some((l) => l.includes("Enlace actual: «Banco Chile»")));

  // Orden: Visa (sugerida) = 1, Banco Chile = 2.
  const change = await run(["1"], { accounts, current });
  assert.deepEqual(change.decisions, [{ kind: "link", externalRef: "cmr-1", accountId: "visa" }]);
});

test("dos externas que eligen la misma cuenta: la segunda advierte", async () => {
  const accounts = [acc({ id: "visa", name: "Visa", type: "credit_card" })];
  const r = await run(["1", "1", "n", "0"], {
    externals: [card({ ref: "cmr-1" }), card({ ref: "cmr-2", name: "Otra tarjeta" })],
    accounts,
  });
  assert.equal(r.decisions.length, 1);
  assert.ok(r.output.some((l) => l.includes("ya enlazada a falabella cmr-1")));
  assert.ok(r.output.some((l) => l.includes("ya está enlazada a falabella cmr-1")));
});

test("tres respuestas inválidas omiten la cuenta sin colgarse", async () => {
  const r = await run(["x", "99", "zzz"]);
  assert.deepEqual(r.decisions, []);
});
