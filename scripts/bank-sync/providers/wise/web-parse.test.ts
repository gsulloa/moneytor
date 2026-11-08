import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { planSync } from "../../core/engine.ts";
import type { LinkedAccount } from "../../core/engine.ts";
import { BankSyncError } from "../../core/errors.ts";
import type { DateRange, ExternalAccount } from "../../core/provider.ts";
import { hasTransferHint } from "../../core/text.ts";
import {
  activityDirection,
  activityStatus,
  activityWindows,
  allTransactionsUrl,
  collectActivities,
  isLoggedInUrl,
  matchActivitiesUrl,
  matchBalancesUrl,
  normalizeActivities,
  parseActivities,
  parseWebBalances,
  parseWiseAmount,
  parseWiseMode,
  scrubWebCapture,
  splitWindow,
  webAccounts,
} from "./web-parse.ts";
import type { WiseActivity } from "./web-parse.ts";

const fx = (name: string): unknown =>
  JSON.parse(readFileSync(`scripts/bank-sync/providers/wise/fixtures/web/${name}`, "utf8"));

const OCT: DateRange = { from: "2026-10-01", to: "2026-10-31" };
const OWN = new Set(["EUR", "CLP", "JPY"]);
const acts = (): WiseActivity[] => parseActivities(fx("activities-2026-10.json"));
const run = (a: WiseActivity[] = acts(), own: ReadonlySet<string> = OWN) =>
  normalizeActivities(a, { range: OCT, ownCurrencies: own });
const act = (o: Partial<WiseActivity> = {}): WiseActivity => ({ id: "x", ...o });

test("parseWiseAmount: formatos válidos", () => {
  assert.deepEqual(parseWiseAmount("<sensitive>9.999,99</sensitive> EUR"), {
    minor: BigInt(999999),
    currency: "EUR",
    sign: null,
  });
  assert.equal(parseWiseAmount("<sensitive>9.999.999</sensitive> CLP").minor, BigInt(9999999));
  assert.equal(parseWiseAmount("1.500 JPY").minor, BigInt(1500));
  assert.equal(parseWiseAmount("+ <sensitive>50,00</sensitive> EUR").sign, "+");
  for (const t of ["-12,30 EUR", "−12,30 EUR"]) {
    const r = parseWiseAmount(t);
    assert.equal(r.sign, "-");
    assert.equal(r.minor, BigInt(1230));
  }
  assert.equal(parseWiseAmount("0,5 EUR").minor, BigInt(50));
  assert.equal(parseWiseAmount("12 EUR").minor, BigInt(1200));
});

test("parseWiseAmount: formatos inválidos lanzan", () => {
  for (const t of ["12,345 EUR", "1,5 CLP", "1.23,45 EUR", "abc", "12,30"]) {
    assert.throws(() => parseWiseAmount(t), BankSyncError, t);
  }
});

test("activityDirection sigue la precedencia", () => {
  assert.equal(activityDirection(act({ thumbnail: "icon://out" }), "+"), "in");
  assert.equal(activityDirection(act({ thumbnail: "icon://in" }), "-"), "out");
  assert.equal(activityDirection(act({ thumbnail: "icon://in" }), null), "in");
  assert.equal(activityDirection(act({ thumbnail: "icon://out" }), null), "out");
  assert.equal(activityDirection(act({ description: "Añadido" }), null), "in");
  assert.equal(activityDirection(act({ description: "Gastado" }), null), "out");
  assert.equal(
    activityDirection(act({ resource: { type: "BALANCE_CASHBACK", id: 1 }, description: "?" }), null),
    "in",
  );
  assert.equal(
    activityDirection(act({ resource: { type: "CARD_TRANSACTION", id: 1 }, description: "?" }), null),
    "out",
  );
  assert.equal(activityDirection(act({ resource: { type: "CONVERSION", id: 1 } }), null), "out");
  assert.equal(activityDirection(act({ description: "Otra cosa" }), null), null);
});

test("activityStatus", () => {
  assert.equal(activityStatus("COMPLETED"), "posted");
  assert.equal(activityStatus("IN_PROGRESS"), "pending");
  assert.equal(activityStatus("UPCOMING"), "pending");
  assert.equal(activityStatus("CANCELLED"), "cancelled");
  assert.equal(activityStatus("OTHER"), "unknown");
  assert.equal(activityStatus(null), "unknown");
});

test("normalizeActivities sobre el fixture", () => {
  const { items, warnings } = run();
  const byId = (id: string, cur: string) =>
    items.find((i) => i.movement.externalId === id && i.currency === cur)?.movement;
  const id = (n: number) => `${n === 11 ? "MYSTERY" : "TRANSFER"}:${9000000 + n}`;

  const a1 = byId(id(1), "EUR");
  assert.ok(a1);
  assert.equal(a1.direction, "out");
  assert.equal(a1.amountMinor, BigInt(123456));
  assert.equal(a1.date, "2026-10-10");
  assert.ok(a1.description.includes("TRANSFERENCIA WISE A TITULAR FICTICIO - 1.300.000 CLP"));
  assert.ok(hasTransferHint(a1.description));

  const a2 = byId(id(2), "EUR");
  assert.equal(a2?.direction, "in");
  assert.equal(a2?.amountMinor, BigInt(5000));

  const a3 = byId(`CARD_TRANSACTION:${9000000 + 3}`, "EUR");
  assert.equal(a3?.direction, "out");
  assert.equal(a3?.amountMinor, BigInt(1230));
  assert.equal(a3?.counterparty?.name, "Comercio & Cía");

  const a4 = byId(`BALANCE_DEPOSIT:${9000000 + 4}`, "EUR");
  assert.equal(a4?.direction, "in");
  assert.equal(a4?.amountMinor, BigInt(50000));
  assert.ok(a4 && hasTransferHint(a4.description));

  const cid = `CONVERSION:${9000000 + 5}`;
  const out = byId(cid, "EUR");
  const inn = byId(cid, "CLP");
  assert.equal(out?.direction, "out");
  assert.equal(out?.amountMinor, BigInt(10000));
  assert.equal(inn?.direction, "in");
  assert.equal(inn?.amountMinor, BigInt(105000));

  assert.equal(byId(id(6), "EUR"), undefined);
  const a7 = byId(id(7), "EUR");
  assert.equal(a7?.status, "pending");
  assert.equal(a7?.date, "2026-10-25");
  const a8 = byId(`CARD_TRANSACTION:${9000000 + 8}`, "JPY");
  assert.equal(a8?.amountMinor, BigInt(1500));
  assert.equal(byId(id(9), "EUR"), undefined);
  assert.equal(byId(id(10), "EUR")?.date, "2026-10-01");
  assert.equal(byId(id(11), "EUR"), undefined);

  assert.ok(warnings.some((w) => w.includes("1 actividades sin dirección reconocible")));
  assert.ok(!warnings.join(" ").includes("Titular"));
  assert.ok(!warnings.join(" ").includes("Comercio"));
});

test("una conversión sin balance destino emite una sola pata", () => {
  const { items } = run(acts(), new Set(["EUR"]));
  const conv = items.filter((i) => i.movement.externalId.startsWith("CONVERSION:"));
  assert.equal(conv.length, 1);
  assert.equal(conv[0].currency, "EUR");
});

test("normalizeActivities deduplica", () => {
  const once = run();
  const twice = run([...acts(), ...acts()]);
  assert.equal(twice.items.length, once.items.length);
});

test("activityWindows", () => {
  assert.deepEqual(activityWindows({ from: "2026-09-15", to: "2026-11-07" }, "2026-11-07"), [
    { from: "2026-09-14", to: "2026-09-30" },
    { from: "2026-10-01", to: "2026-10-31" },
    { from: "2026-11-01", to: "2026-11-07" },
  ]);
  assert.deepEqual(activityWindows(OCT, "2026-11-07"), [
    { from: "2026-09-30", to: "2026-09-30" },
    { from: "2026-10-01", to: "2026-10-31" },
    { from: "2026-11-01", to: "2026-11-01" },
  ]);
  assert.deepEqual(activityWindows({ from: "2028-02-10", to: "2028-02-20" }, "2030-01-01"), [
    { from: "2028-02-09", to: "2028-02-21" },
  ]);
  const w = activityWindows({ from: "2026-11-01", to: "2026-11-07" }, "2026-11-07");
  assert.equal(w[w.length - 1].to, "2026-11-07");
});

test("splitWindow", () => {
  const month = splitWindow({ from: "2026-10-01", to: "2026-10-31" });
  assert.equal(month.length, 5);
  assert.deepEqual(month[0], { from: "2026-10-01", to: "2026-10-07" });
  assert.deepEqual(month[4], { from: "2026-10-29", to: "2026-10-31" });
  const week = splitWindow({ from: "2026-10-01", to: "2026-10-07" });
  assert.equal(week.length, 7);
  assert.deepEqual(week[0], { from: "2026-10-01", to: "2026-10-01" });
  assert.deepEqual(splitWindow({ from: "2026-10-01", to: "2026-10-01" }), []);
});

const many = (n: number): WiseActivity[] => Array.from({ length: n }, (_, i) => act({ id: `a${i}` }));

test("collectActivities parte las ventanas llenas", async () => {
  const asked: string[] = [];
  const warns: string[] = [];
  let pauses = 0;
  const res = await collectActivities({
    range: OCT,
    today: "2026-11-07",
    fetchWindow: async (w) => {
      asked.push(`${w.from}..${w.to}`);
      const full = w.from === "2026-10-01" && w.to === "2026-10-31";
      return { activities: many(full ? 50 : 3), pageSize: 50 };
    },
    onWarn: (m) => warns.push(m),
    pause: async () => void pauses++,
  });
  assert.deepEqual(asked, [
    "2026-09-30..2026-09-30",
    "2026-10-01..2026-10-31",
    "2026-10-01..2026-10-07",
    "2026-10-08..2026-10-14",
    "2026-10-15..2026-10-21",
    "2026-10-22..2026-10-28",
    "2026-10-29..2026-10-31",
    "2026-11-01..2026-11-01",
  ]);
  assert.equal(res.length, 7 * 3);
  assert.ok(warns.some((m) => m.includes("se parte en ventanas más chicas")));
  assert.equal(pauses, asked.length - 1);
});

test("collectActivities acepta un día lleno con aviso", async () => {
  const warns: string[] = [];
  const res = await collectActivities({
    range: { from: "2026-10-10", to: "2026-10-10" },
    today: "2026-11-07",
    fetchWindow: async (w) => ({ activities: many(w.from <= "2026-10-10" && w.to >= "2026-10-10" ? 50 : 0), pageSize: 50 }),
    onWarn: (m) => warns.push(m),
  });
  assert.equal(res.length, 50);
  assert.ok(warns.some((m) => m.includes("podrían faltar")));
});

test("matchers de URL", () => {
  assert.equal(
    matchActivitiesUrl("https://wise.com/gateway/v1/profiles/12345678/activities/list/"),
    "12345678",
  );
  assert.equal(matchActivitiesUrl("https://wise.com/gateway/v1/profiles/12345678/activities/list"), "12345678");
  assert.equal(matchActivitiesUrl("https://otro.com/gateway/v1/profiles/1/activities/list/"), null);
  assert.equal(matchActivitiesUrl("https://wise.com/gateway/v1/profiles/abc/activities/list/"), null);
  assert.equal(matchActivitiesUrl("no es url"), null);
  assert.equal(
    matchBalancesUrl("https://wise.com/gateway/v4/profiles/12345678/balances?types=STANDARD"),
    "12345678",
  );
  assert.equal(matchBalancesUrl("https://wise.com/gateway/v2/profiles/12345678/balances"), null);
  assert.equal(isLoggedInUrl("https://wise.com/home"), true);
  assert.equal(isLoggedInUrl("https://wise.com/all-transactions?from=a"), true);
  assert.equal(isLoggedInUrl("https://wise.com/login"), false);
  assert.equal(isLoggedInUrl("https://accounts.google.com/home"), false);
  assert.equal(isLoggedInUrl("x"), false);
  assert.equal(
    allTransactionsUrl(OCT),
    "https://wise.com/all-transactions?from=2026-10-01&to=2026-10-31",
  );
});

test("cuentas y balances", () => {
  assert.deepEqual(
    webAccounts("12345678", ["JPY", "EUR"]).map((a) => a.ref),
    ["wise:12345678:EUR", "wise:12345678:JPY"],
  );
  assert.throws(() => webAccounts("abc", ["EUR"]), BankSyncError);
  assert.deepEqual(parseWebBalances(fx("balances.json")), [
    { currency: "EUR" },
    { currency: "CLP" },
    { currency: "JPY" },
  ]);
  assert.equal(parseWebBalances({}), null);
});

test("scrubWebCapture", () => {
  const out = JSON.stringify(
    scrubWebCapture([{ title: "<strong>Nombre Real</strong>", note: "secreto", attachments: [1], x: 1 }]),
  );
  assert.ok(out.includes("[contraparte]"));
  assert.ok(!out.includes("Nombre Real"));
  assert.ok(!out.includes("secreto"));
  assert.ok(!out.includes("attachments"));
});

test("parseWiseMode", () => {
  assert.equal(parseWiseMode(undefined), "browser");
  assert.equal(parseWiseMode(""), "browser");
  assert.equal(parseWiseMode("API"), "api");
  assert.throws(() => parseWiseMode("x"), BankSyncError);
});

test("una conversión se planifica como una sola transferencia", () => {
  const { items } = run();
  const link = (cur: string): LinkedAccount => {
    const external: ExternalAccount = {
      ref: `wise:12345678:${cur}`,
      name: `Wise ${cur}`,
      kind: "wallet",
      currency: cur,
    };
    return {
      externalRef: external.ref,
      accountId: `wise-${cur.toLowerCase()}`,
      accountName: external.name,
      currency: cur,
      external,
    };
  };
  const conv = items
    .filter((i) => i.movement.externalId.startsWith("CONVERSION:"))
    .map((i) => ({ account: link(i.currency), movement: i.movement }));
  assert.equal(conv.length, 2);
  const result = planSync({
    range: OCT,
    includePending: false,
    items: conv,
    existingExternalKeys: new Set(),
    windowTxs: [],
    categorize: (() => ({ via: "respaldo", categoryId: null, name: "Por categorizar" })) as never,
  });
  assert.equal(result.counts.transfer, 1);
  assert.equal(result.counts.create, 0);
});
