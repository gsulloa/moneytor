import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BankSyncError } from "../../core/errors.ts";
import type { DateRange } from "../../core/provider.ts";
import {
  accrualDirection,
  activityDirection,
  activityFields,
  activitySummary,
  diagPathTemplate,
  discoverJars,
  activityStatus,
  activityWindows,
  allTransactionsUrl,
  collectActivities,
  detailTargets,
  detailUrl,
  formatWiseAmount,
  gatewayPathTemplate,
  isAccrualCharge,
  isInterbalance,
  isLoggedInUrl,
  jarActivitiesUrl,
  jarMembership,
  jarSlug,
  matchActivitiesUrl,
  matchBalancesUrl,
  mergeActivities,
  namedJar,
  parseActivities,
  parseWebBalances,
  parseWiseAmount,
  parseWiseMode,
  requestBalanceIds,
  scrubWebCapture,
  splitWindow,
  titleTarget,
  webAccounts,
} from "./web-parse.ts";
import type { WebBalance, WiseActivity } from "./web-parse.ts";

const fx = (name: string): unknown =>
  JSON.parse(readFileSync(`scripts/bank-sync/providers/wise/fixtures/web/${name}`, "utf8"));

const OCT: DateRange = { from: "2026-10-01", to: "2026-10-31" };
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
  assert.equal(matchBalancesUrl("https://wise.com/gateway/v2/profiles/12345678/balances"), "12345678");
  assert.equal(matchBalancesUrl("https://wise.com/gateway/v4/profiles/1/balances/123"), null);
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

const STD = (id: number, currency: string): WebBalance => ({ id, currency, type: "STANDARD", name: null });

test("cuentas y balances", () => {
  const balances = parseWebBalances(fx("balances.json"));
  assert.deepEqual(balances, [
    { id: 1001, currency: "EUR", type: "STANDARD", name: null, amountMinor: null },
    { id: 1002, currency: "EUR", type: "SAVINGS", name: "Bote", amountMinor: null },
    { id: 1003, currency: "CLP", type: "STANDARD", name: null, amountMinor: null },
    { id: 1004, currency: "JPY", type: "STANDARD", name: null, amountMinor: null },
  ]);
  const accounts = webAccounts("12345678", balances!);
  assert.deepEqual(
    accounts.map((a) => a.ref),
    ["wise:7c222fb2:CLP", "wise:7c222fb2:EUR", "wise:7c222fb2:EUR:bote", "wise:7c222fb2:JPY"],
  );
  assert.ok(accounts.some((a) => a.name === "Wise EUR Bote"));
  const long = webAccounts("123456789", [STD(1, "EUR")]);
  assert.equal(long[0].ref, "wise:f7c3bc1d:EUR");
  assert.ok(!/\d{9,}/.test(long[0].ref));
  const bs7 = webAccounts("123456789", parseWebBalances(fx("balances-bs7.json"))!);
  const jar = bs7.find((a) => a.balanceType === "SAVINGS");
  assert.equal(jar?.ref, "wise:f7c3bc1d:EUR:eur-bote");
  assert.equal(jar?.name, "Wise EUR Bote");
  assert.throws(() => webAccounts("abc", []), BankSyncError);
  assert.equal(parseWebBalances({}), null);
  assert.equal(parseWebBalances({ balances: [STD(1, "EUR")] })?.length, 1);
});

test("parseWebBalances lee el saldo (amount) de cada balance", () => {
  const bs7 = parseWebBalances(fx("balances-bs7.json"))!;
  assert.equal(bs7.find((b) => b.type === "STANDARD")?.amountMinor, BigInt(100050));
  assert.equal(bs7.find((b) => b.type === "SAVINGS")?.amountMinor, BigInt(30000));
  const accounts = webAccounts("123456789", bs7);
  assert.equal(accounts.find((a) => a.balanceType === "STANDARD")?.amountMinor, BigInt(100050));
  assert.equal(accounts.find((a) => a.balanceType === "SAVINGS")?.amountMinor, BigInt(30000));
  // moneda distinta entre balance y amount: no se confía
  const mismatch = parseWebBalances([
    { id: 1, currency: "EUR", type: "STANDARD", name: null, amount: { value: 5, currency: "USD" } },
  ]);
  assert.equal(mismatch?.[0].amountMinor, null);
});

test("jarSlug", () => {
  assert.equal(jarSlug("EUR Bote", 1), "eur-bote");
  assert.equal(jarSlug("Ahorro Viaje ñandú!!", 1), "ahorro-viaje-nandu");
  const anon = jarSlug(null, 2002);
  assert.ok(anon.startsWith("jar-"));
  assert.equal(anon.length, 10);
  assert.equal(jarSlug(null, null), "jar");
});

test("namedJar", () => {
  const bs7 = webAccounts("123456789", parseWebBalances(fx("balances-bs7.json"))!);
  const to = namedJar(act({ shortTitle: "A <strong>EUR Bote</strong>" }), bs7);
  assert.equal(to?.jar.ref, "wise:f7c3bc1d:EUR:eur-bote");
  assert.equal(to?.from, false);
  assert.equal(namedJar(act({ shortTitle: "De <strong>EUR Bote</strong>" }), bs7)?.from, true);
  const old = webAccounts("12345678", parseWebBalances(fx("balances.json"))!);
  assert.ok(namedJar(act({ title: "<strong>EUR Bote</strong>" }), old));
  assert.equal(namedJar(act({ title: "<strong>Titular Ficticio</strong>" }), bs7), null);
});

test("formatWiseAmount", () => {
  assert.equal(formatWiseAmount({ minor: BigInt(1200000), currency: "CLP" }), "1.200.000 CLP");
  assert.equal(formatWiseAmount({ minor: BigInt(100000), currency: "EUR" }), "1.000,00 EUR");
  assert.equal(formatWiseAmount({ minor: BigInt(5), currency: "EUR" }), "0,05 EUR");
});

test("detailTargets y detailUrl", () => {
  const R = { from: "2025-08-25", to: "2025-09-08" };
  const all = parseActivities(fx("activities-bs7.json"));
  assert.deepEqual(detailTargets(all, R).targets, [
    { resourceType: "TRANSFER", resourceId: "7000001", activityId: "QlM3LUE=" },
    { resourceType: "TRANSFER", resourceId: "7000003", activityId: "QlM3LUM=" },
  ]);
  assert.equal(detailTargets([...all, all[0]], R).targets.length, 2);
  assert.equal(detailTargets(all, R, undefined, 1).truncated, 1);
  assert.equal(
    detailUrl({ resourceType: "TRANSFER", resourceId: "7000001", activityId: "x" }),
    "https://wise.com/transactions/activities/by-resource/TRANSFER/7000001",
  );
});

test("gatewayPathTemplate", () => {
  assert.equal(
    gatewayPathTemplate("https://wise.com/gateway/v4/profiles/123456789/balances?x=1"),
    "/gateway/v4/profiles/{id}/balances",
  );
  assert.equal(
    gatewayPathTemplate("https://wise.com/gateway/v3/profiles/1/quotes/11111111-2222-3333-4444-555555555555"),
    "/gateway/v3/profiles/{id}/quotes/{uuid}",
  );
  assert.equal(gatewayPathTemplate("https://otro.com/gateway/v1/x"), null);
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

test("sanitización de capturas: sin nombres, IBAN, BIC ni email", () => {
  const data = {
    activities: parseActivities(fx("activities-bs7.json")),
    detail: fx("detail-bridge.json"),
  };
  const scrubbed = scrubWebCapture(data, { keepNames: ["EUR Bote"] });
  const out = JSON.stringify(scrubbed);
  for (const bad of [
    "Titular Ficticio",
    "Titular",
    "Ficticio",
    "ES9121000418450200054242",
    "ES91 2100",
    "BSCHESMMXXX",
    "titular@example.invalid",
    "example.invalid",
  ]) {
    assert.ok(!out.includes(bad), bad);
  }
  for (const good of ["EUR Bote", "[contraparte]", "****4242"]) {
    assert.ok(out.includes(good), good);
  }
});

test("parseWiseMode", () => {
  assert.equal(parseWiseMode(undefined), "browser");
  assert.equal(parseWiseMode(""), "browser");
  assert.equal(parseWiseMode("API"), "api");
  assert.throws(() => parseWiseMode("x"), BankSyncError);
});

// --- BS-11 (#54) ---

test("discoverJars", () => {
  assert.deepEqual(discoverJars(parseActivities(fx("activities-bs7.json"))), [
    { id: null, currency: "EUR", type: "SAVINGS", name: "EUR Bote" },
  ]);
  assert.deepEqual(discoverJars(parseActivities(fx("activities-2026-10.json"))), []);
  const deposit: WiseActivity = {
    id: "x",
    type: "BALANCE_DEPOSIT",
    shortTitle: "A <strong>Titular Ficticio</strong>",
    primaryAmount: "<sensitive>10</sensitive> EUR",
  };
  assert.deepEqual(discoverJars([deposit], { holderNames: ["Titular Ficticio"] }), []);
});

test("diagPathTemplate", () => {
  assert.equal(
    diagPathTemplate("https://wise.com/gateway/v4/profiles/123/balances"),
    "/gateway/v4/profiles/{id}/balances",
  );
  assert.equal(diagPathTemplate("https://api.wise.com/v1/x/123"), "api.wise.com/v1/x/{id}");
  assert.equal(diagPathTemplate("https://wise.com/static/app.js"), null);
  assert.equal(diagPathTemplate("https://otro.com/x"), null);
});

test("activitySummary", () => {
  const acts = parseActivities(fx("activities-bs11.json"));
  assert.equal(activitySummary(acts[1]), "1.800,00 EUR (2.160.000 CLP) · TRANSFER");
});

// --- #19: movimientos internos con jars y cargos del saldo remunerado ---

test("isInterbalance / isAccrualCharge", () => {
  assert.ok(isInterbalance(act({ resource: { type: "BALANCE_TRANSACTION", id: "1" } })));
  assert.ok(isInterbalance(act({ type: "INTERBALANCE" })));
  assert.ok(isAccrualCharge(act({ resource: { type: "ACCRUAL_CHARGE", id: "1" } })));
  assert.ok(isAccrualCharge(act({ type: "BALANCE_ASSET_FEE" })));
  for (const a of [act({ type: "CONVERSION" }), act({ type: "TRANSFER", resource: { type: "TRANSFER", id: 1 } })]) {
    assert.equal(isInterbalance(a), false);
    assert.equal(isAccrualCharge(a), false);
  }
});

test("titleTarget", () => {
  assert.deepEqual(titleTarget(act({ shortTitle: "A <strong>EUR Bote</strong>" })), {
    dir: "to",
    name: "EUR Bote",
  });
  assert.equal(titleTarget(act({ title: "De <strong>X</strong>" })).dir, "from");
  assert.equal(titleTarget(act({ title: "<strong>X</strong>" })).dir, null);
  assert.deepEqual(titleTarget(act()), { dir: null, name: "" });
});

test("accrualDirection", () => {
  assert.equal(accrualDirection(act(), "+"), "in");
  assert.equal(accrualDirection(act(), "-"), "out");
  assert.equal(accrualDirection(act({ type: "BALANCE_ASSET_FEE" }), null), "out");
  assert.equal(accrualDirection(act({ type: "BALANCE_INTEREST", category: "GENERAL" }), null), "in");
  assert.equal(accrualDirection(act({ type: "ACCRUAL", category: "GENERAL" }), null), null);
});

test("namedJar tolerante con el código de moneda del jar", () => {
  const accounts = webAccounts("123456789", [
    { id: 2001, currency: "EUR", type: "STANDARD", name: null },
    { id: 2002, currency: "EUR", type: "SAVINGS", name: "EUR Bote" },
  ]);
  const r = namedJar(act({ type: "INTERBALANCE", shortTitle: "A <strong>Bote</strong>" }), accounts);
  assert.equal(r?.jar.jarName, "EUR Bote");
  assert.equal(r?.from, false);
  const c = namedJar(
    act({ resource: { type: "ACCRUAL_CHARGE", id: "1" }, shortTitle: "<strong>Bote</strong>" }),
    accounts,
  );
  assert.equal(c?.jar.jarName, "EUR Bote");
});

test("namedJar no relaja el calce para pagos a destinatarios", () => {
  const accounts = webAccounts("123456789", [
    { id: 2001, currency: "EUR", type: "STANDARD", name: null },
    { id: 2002, currency: "EUR", type: "SAVINGS", name: "EUR Bote" },
  ]);
  for (const a of [
    act({ type: "TRANSFER", shortTitle: "A <strong>Bote</strong>" }),
    act({ type: "CARD_TRANSACTION", title: "<strong>Bote</strong>" }),
  ]) {
    assert.equal(namedJar(a, accounts), null);
  }
});

test("discoverJars incluye movimientos internos pero no cargos", () => {
  const found = discoverJars(parseActivities(fx("activities-jar-19.json")));
  assert.deepEqual(found, [
    { id: null, currency: "EUR", type: "SAVINGS", name: "EUR Bote" },
    { id: null, currency: "EUR", type: "SAVINGS", name: "Ahorro Viaje" },
  ]);
});

test("activityFields", () => {
  const [first] = parseActivities(fx("activities-jar-19.json"));
  const text = activityFields(first);
  for (const part of [
    "tipo INTERBALANCE",
    "recurso BALANCE_TRANSACTION",
    "monto sin signo",
    "sin monto secundario",
  ]) {
    assert.ok(text.includes(part), part);
  }
});

test("jarActivitiesUrl valida el id; requestBalanceIds lee balanceIds (#24)", () => {
  assert.equal(jarActivitiesUrl("2002"), "https://wise.com/all-transactions?balance=2002");
  assert.throws(() => jarActivitiesUrl("abc"), BankSyncError);
  assert.deepEqual(requestBalanceIds({ balanceIds: [2002, "2003"] }), ["2002", "2003"]);
  assert.equal(requestBalanceIds({}), null);
  assert.equal(requestBalanceIds(null), null);
});

test("mergeActivities une sin duplicar; jarMembership atribuye solo claves de un jar (#24)", () => {
  const f = fx("activities-jar-24.json") as { main: unknown; jar: unknown };
  const main = parseActivities(f.main);
  const jarActs = parseActivities(f.jar);
  const merged = mergeActivities(main, jarActs);
  const keys = merged.map((a) => `${a.resource?.type}:${a.resource?.id}`);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(merged.length, 6);
  assert.ok(keys.includes("TRANSFER:8800005") && keys.includes("TRANSFER:8800006"));
  assert.equal(main.length, 4);

  const bs7 = webAccounts("123456789", parseWebBalances(fx("balances-bs7.json"))!);
  const jar = bs7.find((a) => a.balanceType === "SAVINGS")!;
  const m = jarMembership([{ jar, activities: jarActs }]);
  assert.equal(m.get("TRANSFER:8800001")?.name, jar.name);
  const other = { ...jar, ref: `${jar.ref}-otro`, balanceId: "2999", name: "Otro" };
  assert.equal(
    jarMembership([
      { jar, activities: jarActs },
      { jar: other, activities: jarActs },
    ]).size,
    0,
  );
});
