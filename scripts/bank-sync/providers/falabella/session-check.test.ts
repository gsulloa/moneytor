import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkStoredSession,
  classifySessionPage,
  clientAreaMarkers,
  hasClientAreaSignals,
  isPublicHomeUrl,
  sessionReasonText,
  type SessionNotLoggedReason,
  isBankUrl,
  isChromeErrorUrl,
  isNetworkNavError,
  sessionNetworkError,
} from "./session-check.ts";

const CHROME_ERR = "chrome-error://chromewebdata/";
const BANK = "https://www.bancofalabella.cl/web-clientes/x?q=1";

test("isChromeErrorUrl", () => {
  for (const u of [CHROME_ERR, "chrome-error://chromewebdata/#x"]) assert.equal(isChromeErrorUrl(u), true);
  for (const u of ["https://www.bancofalabella.cl/", "about:blank", "", "no-es-url", "https://chromewebdata.example.com/"])
    assert.equal(isChromeErrorUrl(u), false);
});

test("isBankUrl", () => {
  assert.equal(isBankUrl("https://www.bancofalabella.cl/web-clientes/x"), true);
  for (const u of ["https://evil-bancofalabella.cl.example.com/", CHROME_ERR, "about:blank"])
    assert.equal(isBankUrl(u), false);
});

test("isNetworkNavError", () => {
  for (const m of [
    "page.goto: net::ERR_INTERNET_DISCONNECTED at https://ejemplo.test/",
    "net::ERR_NAME_NOT_RESOLVED",
    "net::ERR_ABORTED",
  ])
    assert.equal(isNetworkNavError(new Error(m)), true);
  const t = new Error("x");
  t.name = "TimeoutError";
  assert.equal(isNetworkNavError(t), true);
  assert.equal(isNetworkNavError(new Error("Target closed")), false);
  assert.equal(isNetworkNavError(null), false);
  assert.equal(isNetworkNavError("texto"), false);
});

type Step = { url: string; throws?: Error };
function harness(steps: Step[], loggedIn: boolean[] = [], duringPoll?: string) {
  const c = { gotos: 0, pauses: 0, warns: [] as string[], polls: 0 };
  let current = "about:blank";
  const page = {
    url: () => current,
    goto: async () => {
      const s = steps[Math.min(c.gotos, steps.length - 1)];
      c.gotos++;
      current = s.url;
      if (s.throws) throw s.throws;
      return null;
    },
  };
  const opts = {
    url: "https://www.bancofalabella.cl/x",
    navTimeoutMs: 1,
    waitLoggedIn: async () => {
      const r = loggedIn[Math.min(c.polls, loggedIn.length - 1)] ?? false;
      c.polls++;
      if (duringPoll && c.polls === 1) current = duringPoll;
      return r;
    },
    pause: async () => {
      c.pauses++;
    },
    log: { warn: (m: string) => void c.warns.push(m) },
  };
  return { page, opts, c };
}
const netErr = () => new Error("page.goto: net::ERR_INTERNET_DISCONNECTED");

test("logged in on first try", async () => {
  const h = harness([{ url: BANK }], [true]);
  assert.deepEqual(await checkStoredSession(h.page, h.opts), { kind: "logged_in" });
  assert.equal(h.c.gotos, 1);
  assert.equal(h.c.pauses, 0);
});

test("expired session: no_session without retry", async () => {
  const h = harness([{ url: BANK }], [false]);
  assert.deepEqual(await checkStoredSession(h.page, h.opts), { kind: "no_session", where: "www.bancofalabella.cl/web-clientes/x" });
  assert.equal(h.c.gotos, 1);
  assert.equal(h.c.pauses, 0);
});

test("network error then ok", async () => {
  const h = harness([{ url: CHROME_ERR, throws: netErr() }, { url: BANK }], [true]);
  assert.deepEqual(await checkStoredSession(h.page, h.opts), { kind: "logged_in" });
  assert.equal(h.c.gotos, 2);
  assert.equal(h.c.pauses, 1);
  assert.equal(h.c.warns.length, 1);
  assert.match(h.c.warns[0], /chromewebdata\//);
  assert.match(h.c.warns[0], /No se envía la clave/);
  assert.equal(h.c.polls, 1);
});

test("two network failures: network_error, exactly 2 gotos, no polling", async () => {
  const h = harness([{ url: CHROME_ERR, throws: netErr() }]);
  assert.deepEqual(await checkStoredSession(h.page, h.opts), { kind: "network_error", where: "chromewebdata/" });
  assert.equal(h.c.gotos, 2);
  assert.equal(h.c.polls, 0);
});

test("goto without exception but chrome error url counts as network", async () => {
  const h = harness([{ url: CHROME_ERR }, { url: BANK }], [true]);
  assert.deepEqual(await checkStoredSession(h.page, h.opts), { kind: "logged_in" });
  assert.equal(h.c.gotos, 2);
});

test("ERR_ABORTED landing on the bank is an expired session", async () => {
  const h = harness([{ url: BANK, throws: new Error("net::ERR_ABORTED") }], [false]);
  const r = await checkStoredSession(h.page, h.opts);
  assert.equal(r.kind, "no_session");
  assert.equal(h.c.gotos, 1);
});

test("TimeoutError on about:blank twice is network_error", async () => {
  const t = new Error("Timeout");
  t.name = "TimeoutError";
  const h = harness([{ url: "about:blank", throws: t }]);
  assert.equal((await checkStoredSession(h.page, h.opts)).kind, "network_error");
  assert.equal(h.c.gotos, 2);
});

test("chrome error during polling retries; then no_session", async () => {
  const h = harness([{ url: BANK }], [false, false], CHROME_ERR);
  const r = await checkStoredSession(h.page, h.opts);
  assert.equal(r.kind, "no_session");
  assert.equal(h.c.gotos, 2);
  assert.equal(h.c.pauses, 1);
});

test("non-network error on about:blank is no_session without retry", async () => {
  const h = harness([{ url: "about:blank", throws: new Error("Target closed") }], [false]);
  assert.equal((await checkStoredSession(h.page, h.opts)).kind, "no_session");
  assert.equal(h.c.gotos, 1);
});

test("retries: 0 gives a single goto", async () => {
  const h = harness([{ url: CHROME_ERR, throws: netErr() }]);
  assert.equal((await checkStoredSession(h.page, { ...h.opts, retries: 0 })).kind, "network_error");
  assert.equal(h.c.gotos, 1);
});

test("sessionNetworkError", () => {
  const e = sessionNetworkError("chromewebdata/", false);
  assert.equal(e.code, "network");
  assert.match(e.message, /No se envió tu clave/);
  assert.match(e.message, /chromewebdata\//);
  assert.doesNotMatch(e.message, /no sirvió/);
  assert.match(e.message, /sesión guardada/);
  assert.match(sessionNetworkError("x", true).message, /sesión abierta en tu Chrome/);
});

const AREA = "https://web2.bancofalabella.cl/web-clientes/techbank-client";

test("classifySessionPage: sesión válida y motivos de rechazo", () => {
  const ok = { productLinks: 2, loginFormVisible: false };
  assert.deepEqual(classifySessionPage({ url: AREA, ...ok }), { kind: "logged_in" });
  assert.deepEqual(classifySessionPage({ url: `${AREA}?x=1#/home`, ...ok }), { kind: "logged_in" });
  assert.deepEqual(
    classifySessionPage({ url: "https://www.bancofalabella.cl/web-clientes/techbank-client", ...ok }),
    { kind: "logged_in" },
  );
  const reason = (s: Parameters<typeof classifySessionPage>[0]) => {
    const v = classifySessionPage(s);
    return v.kind === "not_logged_in" ? v.reason : "logged_in";
  };
  assert.equal(reason({ url: "https://www.bancofalabella.cl/", ...ok }), "otra-ruta");
  assert.equal(reason({ url: AREA, productLinks: 2, loginFormVisible: true }), "formulario-de-login");
  assert.equal(reason({ url: AREA, productLinks: 0, loginFormVisible: false }), "sin-productos");
  assert.equal(
    reason({ url: "https://bancofalabella.cl.example.com/web-clientes/techbank-client", ...ok }),
    "fuera-del-banco",
  );
  assert.equal(reason({ url: "about:blank", ...ok }), "fuera-del-banco");
});

test("sessionReasonText: texto para cada motivo", () => {
  const all: SessionNotLoggedReason[] = ["fuera-del-banco", "otra-ruta", "formulario-de-login", "sin-productos"];
  for (const r of all) assert.ok(sessionReasonText(r).length > 0);
});

const CLIENT_AREA = "https://web2.bancofalabella.cl/web-clientes/techbank-client";
const HOME = "https://www.bancofalabella.cl/";
const STRONG = ["ultima-conexion", "saludo"] as const;

test("clientAreaMarkers", () => {
  const text =
    "Seguros Viajes\nÚltima conexión en la web • 01-01-2026 a las 10:00\nHolaPersona Inventada\n$1.234\nTransferir\nPagar o recargar\nMIS PRODUCTOS\nTérminos y condiciones";
  assert.deepEqual(clientAreaMarkers(text), ["ultima-conexion", "saludo", "mis-productos", "transferir"]);
  assert.deepEqual(
    clientAreaMarkers("Mi Cuenta\nEn estos momentos no lo podemos atender, por favor inténtelo más tarde."),
    [],
  );
});

test("hasClientAreaSignals", () => {
  assert.equal(hasClientAreaSignals(["mis-productos", "transferir"]), false);
  assert.equal(hasClientAreaSignals(["ultima-conexion"]), false);
  assert.equal(hasClientAreaSignals(["ultima-conexion", "saludo"]), true);
});

test("classifySessionPage con marcadores", () => {
  assert.deepEqual(
    classifySessionPage({ url: CLIENT_AREA, productLinks: 0, loginFormVisible: false, markers: STRONG }),
    { kind: "client_area" },
  );
  assert.deepEqual(
    classifySessionPage({ url: CLIENT_AREA, productLinks: 0, loginFormVisible: true, markers: STRONG }),
    { kind: "not_logged_in", reason: "formulario-de-login" },
  );
  assert.deepEqual(
    classifySessionPage({ url: CLIENT_AREA, productLinks: 2, loginFormVisible: false, markers: STRONG }),
    { kind: "logged_in" },
  );
  assert.deepEqual(classifySessionPage({ url: HOME, productLinks: 0, loginFormVisible: false, markers: STRONG }), {
    kind: "not_logged_in",
    reason: "otra-ruta",
  });
  assert.deepEqual(
    classifySessionPage({
      url: CLIENT_AREA,
      productLinks: 0,
      loginFormVisible: false,
      markers: ["mis-productos", "transferir"],
    }),
    { kind: "not_logged_in", reason: "sin-productos" },
  );
  assert.deepEqual(classifySessionPage({ url: CLIENT_AREA, productLinks: 0, loginFormVisible: false }), {
    kind: "not_logged_in",
    reason: "sin-productos",
  });
});

test("isPublicHomeUrl", () => {
  for (const u of [HOME, "https://www.bancofalabella.cl", "https://www.bancofalabella.cl/?x=1"])
    assert.equal(isPublicHomeUrl(u), true);
  for (const u of [CLIENT_AREA, "https://www.bancofalabella.cl/personas", "https://ejemplo.test/", "about:blank"])
    assert.equal(isPublicHomeUrl(u), false);
});

function withHome(h: ReturnType<typeof harness>, result: boolean | Error) {
  const c = { homes: 0 };
  const enterFromHome = async () => {
    c.homes++;
    if (result instanceof Error) throw result;
    return result;
  };
  return { opts: { ...h.opts, enterFromHome }, c };
}

test("enterFromHome: home pública y entra -> logged_in", async () => {
  const h = harness([{ url: HOME }], [false]);
  const e = withHome(h, true);
  assert.deepEqual(await checkStoredSession(h.page, e.opts), { kind: "logged_in" });
  assert.equal(h.c.gotos, 1);
  assert.equal(e.c.homes, 1);
});

test("enterFromHome: no entra -> no_session", async () => {
  const h = harness([{ url: HOME }], [false]);
  const e = withHome(h, false);
  assert.deepEqual(await checkStoredSession(h.page, e.opts), { kind: "no_session", where: "www.bancofalabella.cl/" });
  assert.equal(e.c.homes, 1);
});

test("enterFromHome: no se llama fuera de la home pública", async () => {
  const h = harness([{ url: CLIENT_AREA }], [false]);
  const e = withHome(h, true);
  assert.equal((await checkStoredSession(h.page, e.opts)).kind, "no_session");
  assert.equal(e.c.homes, 0);
});

test("enterFromHome: si lanza, no se propaga", async () => {
  const h = harness([{ url: HOME }], [false]);
  const e = withHome(h, new Error("boom"));
  assert.equal((await checkStoredSession(h.page, e.opts)).kind, "no_session");
  assert.equal(e.c.homes, 1);
});

test("enterFromHome: a lo más una vez aunque haya reintento", async () => {
  const h = harness([{ url: HOME }, { url: HOME }], [false, false], CHROME_ERR);
  const e = withHome(h, false);
  await checkStoredSession(h.page, e.opts);
  assert.ok(e.c.homes <= 1);
});
