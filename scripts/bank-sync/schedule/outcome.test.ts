import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_COUNTS } from "../core/events.ts";
import type { RunSummary } from "../core/events.ts";
import { decideOutcome, preflightNotification, waitingNotification } from "./outcome.ts";
import type { ChildOutcome } from "./outcome.ts";

const ctx = { now: new Date("2026-11-10T12:30:00.000Z"), logName: "2026-11-10.log" };
const outcome = (o: Partial<ChildOutcome> = {}): ChildOutcome => ({
  provider: "bancochile",
  exitCode: 0,
  timedOut: false,
  aborted: false,
  result: null,
  errorCode: null,
  ...o,
});
const result = (over: Partial<RunSummary> = {}): RunSummary => ({
  committed: true,
  counts: EMPTY_COUNTS,
  written: null,
  reviewFingerprints: [],
  unlinkedAccounts: 0,
  missingLinked: [],
  warnings: [],
  ...over,
});
const written = (w: Partial<NonNullable<RunSummary["written"]>>) => ({
  importCreated: true,
  created: 0,
  linked: 0,
  transfers: 0,
  converted: 0,
  ...w,
});

test("auth y blocked pausan; el resto no", () => {
  const auth = decideOutcome(outcome({ exitCode: 10, errorCode: "auth" }), [], ctx);
  assert.deepEqual(auth.pause, { since: "2026-11-10T12:30:00.000Z", code: "auth" });
  assert.equal(auth.notifications[0].sound, true);
  assert.equal(
    auth.notifications[0].message,
    "Clave rechazada. Agenda pausada para este banco: mira pnpm bank-sync:schedule status.",
  );
  assert.equal(auth.summary, "Clave rechazada; pausado");
  assert.equal(auth.notifications[0].title, "moneytor · Banco de Chile");

  const blocked = decideOutcome(outcome({ exitCode: 11 }), [], ctx);
  assert.equal(blocked.pause?.code, "blocked");
  assert.equal(blocked.summary, "Clave bloqueada; pausado");

  for (const exitCode of [12, 13, 14, 22]) {
    const d = decideOutcome(outcome({ exitCode }), [], ctx);
    assert.equal(d.pause, null, `exit ${exitCode}`);
  }
  assert.equal(decideOutcome(outcome({ timedOut: true, exitCode: null }), [], ctx).pause, null);
});

test("mensajes por código", () => {
  const msg = (o: Partial<ChildOutcome>) => decideOutcome(outcome(o), [], ctx).notifications[0]?.message;
  assert.equal(
    msg({ exitCode: 12 }),
    "No se completó el segundo factor. Se reintenta en la próxima corrida, o corre a mano con --headful --save-session.",
  );
  assert.equal(msg({ exitCode: 13 }),
    "El banco pidió captcha y la corrida fue sin ventana. Pásalo a con ventana (pnpm bank-sync:schedule install --headful bancochile) para resolverlo en el navegador, o corre a mano con --headful --save-session.",
  );
  assert.equal(msg({ exitCode: 14 }), "Sitio en mantención. Se reintenta en la próxima corrida.");
  assert.equal(
    msg({ timedOut: true, exitCode: null }),
    "La corrida superó 15 min y se cortó. Revisa .bank-sync/logs/2026-11-10.log.",
  );
  assert.equal(msg({ exitCode: 22 }), "Falló (db). Revisa .bank-sync/logs/2026-11-10.log.");
  assert.equal(msg({ exitCode: 1 }), "Falló (unexpected). Revisa .bank-sync/logs/2026-11-10.log.");
  assert.equal(msg({ aborted: true, exitCode: null }), undefined);
  assert.equal(decideOutcome(outcome({ aborted: true, exitCode: null }), [], ctx).summary, "Interrumpida");
  assert.equal(
    msg({ exitCode: 11 }),
    "Clave bloqueada en el banco. Agenda pausada: desbloquéala y corre a mano.",
  );
});

test("ok sin nada", () => {
  const d = decideOutcome(outcome({ result: result() }), [], ctx);
  assert.deepEqual(d.notifications, []);
  assert.equal(d.summary, "Sin cambios");
  assert.deepEqual(d.seenReviews, []);
  const noResult = decideOutcome(outcome(), [], ctx);
  assert.deepEqual(noResult.notifications, []);
  assert.equal(noResult.seenReviews, null);
});

test("escritura en singular y plural", () => {
  const one = decideOutcome(
    outcome({ result: result({ written: written({ created: 1, transfers: 1, converted: 1, linked: 1 }) }) }),
    [],
    ctx,
  );
  assert.equal(
    one.notifications[0].message,
    "Sincronizado: 1 nuevo · 1 transferencia · 1 convertido en transferencia · 1 enlazado. Deshacer en Movimientos → Importar.",
  );
  const many = decideOutcome(
    outcome({ result: result({ written: written({ created: 3, transfers: 2 }) }) }),
    [],
    ctx,
  );
  assert.equal(
    many.notifications[0].message,
    "Sincronizado: 3 nuevos · 2 transferencias. Deshacer en Movimientos → Importar.",
  );
  assert.equal(many.notifications[0].sound, false);
  assert.equal(many.summary, "Sincronizado: 3 nuevos · 2 transferencias");
});

test("huellas nuevas en revisión", () => {
  const d = decideOutcome(
    outcome({ result: result({ reviewFingerprints: ["a", "b", "c"] }) }),
    ["a"],
    ctx,
  );
  assert.equal(
    d.notifications[0].message,
    "2 movimientos nuevos en revisión. Detalle en .bank-sync/logs/2026-11-10.log.",
  );
  assert.deepEqual(d.seenReviews, ["a", "b", "c"]);
  const same = decideOutcome(
    outcome({ result: result({ reviewFingerprints: ["a", "b"] }) }),
    ["a", "b"],
    ctx,
  );
  assert.deepEqual(same.notifications, []);
  const one = decideOutcome(outcome({ result: result({ reviewFingerprints: ["z"] }) }), [], ctx);
  assert.ok(one.notifications[0].message.startsWith("1 movimiento nuevo en revisión."));
});

test("escritura y revisión juntas dan dos notificaciones", () => {
  const d = decideOutcome(
    outcome({ result: result({ written: written({ created: 1 }), reviewFingerprints: ["a"] }) }),
    [],
    ctx,
  );
  assert.equal(d.notifications.length, 2);
});

test("el evento error tiene prioridad sobre el exit code; timedOut gana", () => {
  const d = decideOutcome(outcome({ exitCode: 22, errorCode: "auth" }), [], ctx);
  assert.equal(d.code, "auth");
  assert.equal(decideOutcome(outcome({ exitCode: 10, timedOut: true }), [], ctx).code, "timeout");
  assert.equal(decideOutcome(outcome({ exitCode: 10 }), [], ctx).pause?.code, "auth");
});

test("waiting y preflight", () => {
  assert.deepEqual(waitingNotification("bancochile", "second_factor", 180), {
    title: "moneytor · Banco de Chile",
    message: "Aprueba el ingreso en Mi Pass en tu celular (tienes 3 min).",
    sound: true,
  });
  assert.equal(
    waitingNotification("falabella", "second_factor", 120).message,
    "Completa el segundo factor (tienes 2 min).",
  );
  assert.equal(
    waitingNotification("falabella", "manual", 120).message,
    "El banco pide un paso manual (tienes 2 min).",
  );
  const cap = waitingNotification("bancochile", "captcha", 180);
  assert.equal(cap.message, "Resuelve el captcha en la ventana del navegador (tienes 3 min).");
  assert.equal(cap.sound, true);
  assert.equal(
    preflightNotification("falabella", "missing_credentials").message,
    "Faltan credenciales en el Llavero. Corre pnpm bank-sync:schedule install.",
  );
  assert.equal(
    preflightNotification("falabella", "keychain_error").message,
    "No se pudo leer el Llavero (¿está bloqueado?). Se reintenta en la próxima corrida.",
  );
});

test("antibot: notifica sin sonido y no pausa (distinto de blocked)", () => {
  const d = decideOutcome(outcome({ provider: "falabella", exitCode: 15 }), [], ctx);
  assert.equal(d.code, "antibot");
  assert.equal(d.pause, null);
  assert.equal(d.notifications.length, 1);
  assert.equal(d.notifications[0].sound, false);
  assert.match(d.notifications[0].message, /página incompleta/);
  assert.doesNotMatch(d.notifications[0].message, /captcha/i);
  const b = decideOutcome(outcome({ provider: "falabella", exitCode: 11 }), [], ctx);
  assert.notEqual(b.pause, null);
});

test("network notifica y no pausa", () => {
  const d = decideOutcome(outcome({ exitCode: 16 }), [], ctx);
  assert.equal(d.code, "network");
  assert.equal(d.pause, null);
  assert.equal(d.notifications.length, 1);
  assert.match(d.notifications[0].message, /falla de red/);
  assert.equal(d.summary, "Falla de red");
});

test("partial (salida 24) notifica con las cuentas faltantes y no pausa", () => {
  const d = decideOutcome(
    outcome({ exitCode: 24, result: result({ missingLinked: ["CMR Mastercard Elite 1599"] }) }),
    [],
    ctx,
  );
  assert.equal(d.code, "partial");
  assert.equal(d.pause, null);
  assert.equal(d.notifications[0].sound, true);
  assert.match(d.notifications[0].message, /CMR Mastercard Elite 1599/);
  assert.deepEqual(d.seenReviews, []);
});

test("partial sin evento de resultado igual notifica", () => {
  const d = decideOutcome(outcome({ exitCode: 24 }), [], ctx);
  assert.equal(d.code, "partial");
  assert.equal(d.notifications.length, 1);
  assert.equal(d.pause, null);
});

test("diferencias de saldo nuevas notifican sin sonido y guardan las huellas", () => {
  const d = decideOutcome(outcome({ result: result({ balanceDiffs: ["a", "b"] }) }), [], {
    ...ctx,
    prevSeenBalanceDiffs: ["a"],
  });
  assert.equal(d.notifications.length, 1);
  assert.equal(
    d.notifications[0].message,
    "Saldo distinto al del banco en 1 cuenta. Revisa Cuentas en moneytor.",
  );
  assert.equal(d.notifications[0].sound, false);
  assert.deepEqual(d.seenBalanceDiffs, ["a", "b"]);
});

test("diferencias de saldo ya vistas no notifican; sin resultado no se tocan", () => {
  const seen = decideOutcome(outcome({ result: result({ balanceDiffs: ["a"] }) }), [], {
    ...ctx,
    prevSeenBalanceDiffs: ["a"],
  });
  assert.deepEqual(seen.notifications, []);
  assert.equal(decideOutcome(outcome(), [], ctx).seenBalanceDiffs, null);
});

test("sincronización parcial con diferencias nuevas incluye el aviso de saldo", () => {
  const d = decideOutcome(
    outcome({
      exitCode: 24,
      result: result({ missingLinked: ["X"], balanceDiffs: ["a", "b"] }),
    }),
    [],
    ctx,
  );
  assert.equal(d.code, "partial");
  assert.ok(
    d.notifications.some((n) => n.message.startsWith("Saldo distinto al del banco en 2 cuentas.")),
  );
});

test("santander-es: notificaciones de Santander Key", () => {
  assert.deepEqual(waitingNotification("santander-es", "second_factor", 180), {
    title: "moneytor · Santander España",
    message: "Aprueba el acceso en Santander Key en tu teléfono (tienes 3 min).",
    sound: true,
  });
  const d = decideOutcome(
    outcome({ provider: "santander-es", exitCode: 12, errorCode: "second_factor" }),
    [],
    ctx,
  );
  assert.equal(d.pause, null);
  assert.ok(d.notifications[0].message.startsWith("No se aprobó Santander Key a tiempo. No se pausa"));
});

test("wise: sesión manual sin pausa", () => {
  const w = waitingNotification("wise", "manual", 180);
  assert.equal(w.title, "moneytor · Wise");
  assert.ok(w.message.includes("Tienes 3 min"));
  assert.equal(w.sound, true);
  for (const o of [{ exitCode: 10, errorCode: "auth" as const }, { exitCode: 10 }]) {
    const d = decideOutcome(outcome({ provider: "wise", ...o }), [], ctx);
    assert.equal(d.pause, null);
    assert.ok(d.notifications[0].message.startsWith("La sesión de Wise expiró"));
  }
  const sf = decideOutcome(outcome({ provider: "wise", exitCode: 12 }), [], ctx);
  assert.equal(sf.pause, null);
  assert.ok(sf.notifications[0].message.startsWith("No se inició sesión en Wise a tiempo"));
});
