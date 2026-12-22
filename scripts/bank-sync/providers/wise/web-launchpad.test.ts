import assert from "node:assert/strict";
import { test } from "node:test";
import {
  launchpadShape,
  parseLaunchpadBalances,
  parseLocalizedAmount,
  parseNextData,
} from "./web-launchpad.ts";
import { accountRef } from "./parse.ts";
import { webAccounts } from "./web-parse.ts";

const item = (id: string, cur: string, label: string) => ({
  urn: `urn:wise:balances:${id}`,
  trackingName: `MCA - 900 - Currencies - ${cur} - ${id}`,
  title: label,
  accessibilityLabel: `Saldo ${label}`,
});

// Datos inventados: ids, nombres y montos no corresponden a nadie.
const FIXTURE = {
  props: {
    pageProps: {
      profile: { fullName: "Persona Inventada" },
      launchpadData: {
        components: [
          { type: "HEADER", trackingName: "Header" },
          {
            type: "SECTION",
            trackingName: "Section - Multi Currency Accounts",
            components: [
              {
                type: "MULTI_CURRENCY_ACCOUNT",
                urn: "urn:wise:multi-currency-accounts:900",
                trackingProperties: { productType: "MAIN" },
                header: { style: "WALLET" },
                body: {
                  title: "Cuenta principal",
                  items: [item("111", "EUR", "1.234,56 EUR"), item("112", "USD", "$78.90 USD")],
                },
              },
              {
                type: "MULTI_CURRENCY_ACCOUNT",
                urn: "urn:wise:multi-currency-accounts:901",
                trackingProperties: { productType: "SAVINGS" },
                header: { style: "DEFAULT" },
                body: { title: "EUR Bote", items: [item("222", "EUR", "50,00 €")] },
              },
              {
                type: "MULTI_CURRENCY_ACCOUNT",
                urn: "urn:wise:multi-currency-accounts?=action=open",
                body: { type: "EMPTY", title: "Abrir", items: [] },
              },
            ],
          },
        ],
      },
    },
  },
};

test("parseLaunchpadBalances: MAIN, jar y placeholder", () => {
  const r = parseLaunchpadBalances(FIXTURE);
  assert.deepEqual(r, [
    { id: "111", currency: "EUR", type: "STANDARD", name: null, amountMinor: BigInt(123456) },
    { id: "112", currency: "USD", type: "STANDARD", name: null, amountMinor: BigInt(7890) },
    { id: "222", currency: "EUR", type: "SAVINGS", name: "EUR Bote", amountMinor: BigInt(5000) },
  ]);
});

test("parseLaunchpadBalances: el id externo del jar no cambia", () => {
  const accs = webAccounts("42", parseLaunchpadBalances(FIXTURE) ?? []);
  const refs = accs.map((a) => a.ref);
  assert.ok(refs.includes(`${accountRef("42", "EUR")}:eur-bote`));
  assert.ok(refs.includes(accountRef("42", "EUR")));
  assert.ok(refs.includes(accountRef("42", "USD")));
});

test("parseLaunchpadBalances: estructura que no calza → null", () => {
  assert.equal(parseLaunchpadBalances(null), null);
  assert.equal(parseLaunchpadBalances({ props: { pageProps: {} } }), null);
  assert.equal(
    parseLaunchpadBalances({ props: { pageProps: { launchpadData: { components: [] } } } }),
    null,
  );
});

test("parseLocalizedAmount: formatos", () => {
  assert.equal(parseLocalizedAmount("1.234,56 EUR", "EUR"), BigInt(123456));
  assert.equal(parseLocalizedAmount("€1,234.56", "EUR"), BigInt(123456));
  assert.equal(parseLocalizedAmount("1 234,56 €", "EUR"), BigInt(123456));
  assert.equal(parseLocalizedAmount("1 234,56 €", "EUR"), BigInt(123456));
  assert.equal(parseLocalizedAmount("-€5.00", "EUR"), BigInt(-500));
  assert.equal(parseLocalizedAmount("−5,00 EUR", "EUR"), BigInt(-500));
  assert.equal(parseLocalizedAmount("12 EUR", "EUR"), BigInt(1200));
  assert.equal(parseLocalizedAmount("0,05 EUR", "EUR"), BigInt(5));
  assert.equal(parseLocalizedAmount("1.234.567,89 EUR", "EUR"), BigInt(123456789));
  assert.equal(parseLocalizedAmount("1.234 CLP", "CLP"), BigInt(1234));
});

test("parseLocalizedAmount: ambiguo → null", () => {
  assert.equal(parseLocalizedAmount("1.234 EUR", "EUR"), null); // ¿1234 o 1,234?
  assert.equal(parseLocalizedAmount("$78.90", "USD"), null); // «$» ambiguo
  assert.equal(parseLocalizedAmount("78.90", "USD"), null); // sin moneda
  assert.equal(parseLocalizedAmount("10,00 USD", "EUR"), null); // otra moneda
  assert.equal(parseLocalizedAmount("1,2,3 EUR", "EUR"), null);
  assert.equal(parseLocalizedAmount("10 y 20 EUR", "EUR"), null); // dos números
});

test("parseNextData y launchpadShape: solo claves y tipos", () => {
  assert.equal(parseNextData("no json"), null);
  assert.equal(parseNextData(null), null);
  const shape = JSON.stringify(launchpadShape(FIXTURE));
  assert.ok(shape.includes("trackingName"));
  assert.ok(!shape.includes("Persona Inventada"));
  assert.ok(!shape.includes("EUR Bote"));
  assert.ok(!shape.includes("1.234,56"));
  assert.deepEqual(launchpadShape({}), { launchpadData: "missing" });
  const ids = launchpadShape({
    props: { pageProps: { launchpadData: { "12345": 1, name: true } } },
  });
  assert.deepEqual(ids, { "<id>": "number", name: "boolean" });
});
