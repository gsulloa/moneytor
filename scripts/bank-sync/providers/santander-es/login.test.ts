import assert from "node:assert/strict";
import { test } from "node:test";
import { BankSyncError } from "../../core/errors.ts";
import type { DiagnosticMeta } from "../../core/diagnostics.ts";
import { SAN_MSG } from "./config.ts";
import { classifySanLoginText, loginWithCredentials } from "./login.ts";
import type { SanCreds, SanLoginField, SanLoginUi } from "./login.ts";

const CREDS: SanCreds = { docType: "NIF", document: "00000000T", password: "clave-de-prueba" };

function setup(
  opts: {
    form?: Partial<Record<SanLoginField, boolean>>;
    selectOk?: boolean;
    messages?: string;
    approve?: boolean;
  } = {},
) {
  const calls: string[] = [];
  const diags: { name: string; meta: DiagnosticMeta; screenshot: Uint8Array | null }[] = [];
  const logs: string[] = [];
  let url = "https://example.test/oneweb/";
  let doneChecks = 0;
  const ui: SanLoginUi = {
    findForm: async () => {
      calls.push("findForm");
      return { docType: true, document: true, password: true, submit: true, ...opts.form };
    },
    selectDocType: async () => {
      calls.push("selectDocType");
      return opts.selectOk ?? true;
    },
    typeInto: async (f) => {
      calls.push(`typeInto:${f}`);
      return true;
    },
    submit: async () => {
      calls.push("submit");
      if (opts.approve !== false && !opts.messages) url = "https://example.test/oneweb/global-position";
      return true;
    },
    loginMessages: async () => opts.messages ?? "",
    ariaSnapshot: async () => "- form",
    screenshot: async () => new Uint8Array([1]),
    url: () => url,
  };
  const waits: { kind?: string }[] = [];
  const deps = {
    log: {
      info: (m: string) => logs.push(m),
      warn: (m: string) => logs.push(m),
      error: (m: string) => logs.push(m),
      debug: (m: string) => logs.push(m),
    },
    pause: async () => {},
    waitForHuman: async (o: { kind?: string; done: () => Promise<boolean> }) => {
      waits.push({ kind: o.kind });
      doneChecks++;
      if (!(await o.done())) throw new BankSyncError("second_factor", "vencida");
    },
    saveDiag: async (
      name: string,
      i: { aria: string; screenshot: Uint8Array | null; meta: DiagnosticMeta },
    ) => {
      diags.push({ name, meta: i.meta, screenshot: i.screenshot });
      return ".bank-sync/diagnostics/x";
    },
    isLoggedIn: () => url.endsWith("/oneweb/global-position"),
  };
  return { ui, deps, calls, diags, logs, waits, checks: () => doneChecks };
}

const count = (calls: string[], prefix: string) => calls.filter((c) => c.startsWith(prefix)).length;

test("formulario completo: orden exacto y espera Santander Key", async () => {
  const s = setup();
  await loginWithCredentials(s.ui, CREDS, s.deps);
  assert.deepEqual(s.calls, [
    "findForm",
    "selectDocType",
    "typeInto:document",
    "typeInto:password",
    "submit",
  ]);
  assert.deepEqual(s.waits, [{ kind: "second_factor" }]);
});

test("sin docType no se toca el selector", async () => {
  const s = setup({ form: { docType: false } });
  await loginWithCredentials(s.ui, { ...CREDS, docType: undefined }, s.deps);
  assert.equal(count(s.calls, "selectDocType"), 0);
});

test("falta la clave en el formulario: provider, diagnóstico con captura y nada escrito", async () => {
  const s = setup({ form: { password: false } });
  await assert.rejects(
    loginWithCredentials(s.ui, CREDS, s.deps),
    (e) =>
      e instanceof BankSyncError && e.code === "provider" && e.message.startsWith(SAN_MSG.loginFormMissing),
  );
  assert.equal(s.diags[0].name, "login-form-missing");
  assert.notEqual(s.diags[0].screenshot, null);
  assert.equal(count(s.calls, "typeInto"), 0);
  assert.equal(count(s.calls, "submit"), 0);
});

test("tipo de documento no encontrado: provider y nada escrito", async () => {
  const s = setup({ selectOk: false });
  await assert.rejects(
    loginWithCredentials(s.ui, CREDS, s.deps),
    (e) => e instanceof BankSyncError && e.code === "provider" && e.message === SAN_MSG.loginDocType,
  );
  assert.equal(count(s.calls, "typeInto"), 0);
  assert.equal(s.diags[0].name, "login-doc-type");
});

test("clave incorrecta: auth; acceso bloqueado: blocked; un solo submit", async () => {
  const a = setup({ messages: "Usuario o clave incorrectos" });
  await assert.rejects(
    loginWithCredentials(a.ui, CREDS, a.deps),
    (e) => e instanceof BankSyncError && e.code === "auth",
  );
  assert.equal(count(a.calls, "submit"), 1);
  const b = setup({ messages: "Tu acceso está bloqueado" });
  await assert.rejects(
    loginWithCredentials(b.ui, CREDS, b.deps),
    (e) => e instanceof BankSyncError && e.code === "blocked",
  );
  assert.equal(count(b.calls, "submit"), 1);
});

test("sin aprobación: second_factor y un solo submit", async () => {
  const s = setup({ approve: false });
  await assert.rejects(
    loginWithCredentials(s.ui, CREDS, s.deps),
    (e) => e instanceof BankSyncError && e.code === "second_factor",
  );
  assert.equal(count(s.calls, "submit"), 1);
  assert.equal(count(s.calls, "typeInto"), 2);
});

test("ni los diagnósticos ni los mensajes contienen documento ni clave", async () => {
  const s = setup({ form: { submit: false } });
  let message = "";
  await loginWithCredentials(s.ui, CREDS, s.deps).catch((e: Error) => (message = e.message));
  const all = JSON.stringify(s.diags) + message + s.logs.join("\n");
  assert.ok(!all.includes(CREDS.password));
  assert.ok(!all.includes(CREDS.document));
});

test("classifySanLoginText", () => {
  assert.equal(classifySanLoginText("Usuario o clave incorrectos"), "auth");
  assert.equal(classifySanLoginText("La CLAVE no es válida"), "auth");
  assert.equal(classifySanLoginText("Datos erróneos"), "auth");
  assert.equal(classifySanLoginText("Su acceso ha sido SUSPENDIDO"), "blocked");
  assert.equal(classifySanLoginText("Clave bloqueada"), "blocked");
  assert.equal(classifySanLoginText("Espera la aprobación en tu móvil"), null);
  assert.equal(classifySanLoginText(""), null);
});
