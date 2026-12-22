import assert from "node:assert/strict";
import { test } from "node:test";
import { BankSyncError } from "../../core/errors.ts";
import type { DiagnosticMeta } from "../../core/diagnostics.ts";
import { SAN_MSG } from "./config.ts";
import { ariaComboboxChildTexts, classifySanLoginText, docOptionsIn, docTypeContradicts, docTypeFromAccessibleName, inferDocType, loginWithCredentials, mentionsManyDocTypes, pickOption } from "./login.ts";
import type { SanCreds, SanLoginField, SanLoginUi } from "./login.ts";

const CREDS: SanCreds = { docType: "NIF", document: "00000000T", password: "clave-de-prueba" };

function setup(
  opts: {
    form?: Partial<Record<SanLoginField, boolean>>;
    selectOk?: boolean;
    selected?: string | null;
    aria?: string;
    messages?: string;
    approve?: boolean;
  } = {},
) {
  const calls: string[] = [];
  const diags: { name: string; meta: DiagnosticMeta; screenshot: Uint8Array | null; aria: string }[] = [];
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
    selectedDocType: async () => (opts.selected === undefined ? "NIF" : opts.selected),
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
    ariaSnapshot: async () => opts.aria ?? "- form",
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
      i: { aria: string; screenshot: Uint8Array | null; meta: DiagnosticMeta; html?: string },
    ) => {
      diags.push({ name, meta: i.meta, screenshot: i.screenshot, aria: i.aria });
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

test("sin selector de tipo de documento: provider y nada escrito", async () => {
  const s = setup({ form: { docType: false } });
  await assert.rejects(
    loginWithCredentials(s.ui, CREDS, s.deps),
    (e) => e instanceof BankSyncError && e.code === "provider",
  );
  assert.equal(count(s.calls, "typeInto"), 0);
  assert.equal(count(s.calls, "selectDocType"), 0);
});

test("el tipo seleccionado no coincide o no se puede leer: nada escrito ni enviado", async () => {
  for (const selected of ["NIE", null]) {
    const s = setup({ selected });
    await assert.rejects(
      loginWithCredentials(s.ui, CREDS, s.deps),
      (e) => e instanceof BankSyncError && e.code === "provider" && e.message === SAN_MSG.loginDocTypeUnverified,
    );
    assert.equal(count(s.calls, "typeInto"), 0);
    assert.equal(count(s.calls, "submit"), 0);
    assert.equal(s.diags[0].name, "login-doc-type");
    assert.equal(s.diags[0].meta.want, "NIF");
    assert.equal(s.diags[0].meta.got, selected === null ? "" : "NIE");
  }
});

test("tipo explícito que contradice el documento: advierte y respeta el explícito", async () => {
  const s = setup();
  await loginWithCredentials(s.ui, { ...CREDS, document: "X0000000T" }, s.deps);
  assert.ok(s.logs.some((l) => l.includes("no parece corresponder")));
  assert.equal(count(s.calls, "submit"), 1);
});

test("inferDocType y docTypeContradicts", () => {
  assert.equal(inferDocType("X0000000T"), "NIE");
  assert.equal(inferDocType(" y-0000000t "), "NIE");
  assert.equal(inferDocType("00000000T"), "NIF");
  assert.equal(inferDocType("0000 0000-t"), "NIF");
  assert.equal(inferDocType("AB123456"), null);
  assert.equal(inferDocType(""), null);
  assert.equal(docTypeContradicts("NIF", "X0000000T"), true);
  assert.equal(docTypeContradicts("NIE", "00000000T"), true);
  assert.equal(docTypeContradicts("DNI", "00000000T"), false);
  assert.equal(docTypeContradicts("Pasaporte", "00000000T"), false);
  assert.equal(docTypeContradicts("NIF", "AB123456"), false);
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

test("tipo de documento no encontrado: el diagnóstico del popup redacta documento y clave", async () => {
  const s = setup({ selectOk: false, aria: `- listbox\n- textbox: ${CREDS.document}\n- textbox: ${CREDS.password}` });
  await assert.rejects(loginWithCredentials(s.ui, CREDS, s.deps), (e) => e instanceof BankSyncError);
  assert.equal(s.diags[0].name, "login-doc-options");
  assert.ok(!s.diags[0].aria.includes(CREDS.document));
  assert.ok(!s.diags[0].aria.includes(CREDS.password));
});

test("el tipo elegido debe ser igual al pedido (no basta un prefijo)", async () => {
  const s = setup({ selected: "NIF extranjero" });
  await assert.rejects(
    loginWithCredentials(s.ui, CREDS, s.deps),
    (e) => e instanceof BankSyncError && e.message === SAN_MSG.loginDocTypeUnverified,
  );
  assert.equal(count(s.calls, "typeInto"), 0);
});

test("docTypeFromAccessibleName: sufijo tras «Documento seleccionado»", () => {
  assert.equal(docTypeFromAccessibleName("Documento seleccionado NIF"), "NIF");
  assert.equal(docTypeFromAccessibleName("documento seleccionado  Pasaporte "), "Pasaporte");
  assert.equal(docTypeFromAccessibleName("Documento seleccionado"), null);
  assert.equal(docTypeFromAccessibleName("Tipo de documento"), null);
});

test("tipo de documento no encontrado: provider y nada escrito", async () => {
  const s = setup({ selectOk: false });
  await assert.rejects(
    loginWithCredentials(s.ui, CREDS, s.deps),
    (e) => e instanceof BankSyncError && e.code === "provider" && e.message === SAN_MSG.loginDocType,
  );
  assert.equal(count(s.calls, "typeInto"), 0);
  assert.equal(s.diags[0].name, "login-doc-options");
});

test("clave incorrecta: auth; acceso bloqueado: blocked; un solo submit", async () => {
  const a = setup({ messages: "Usuario o clave incorrectos" });
  await assert.rejects(
    loginWithCredentials(a.ui, CREDS, a.deps),
    (e) => e instanceof BankSyncError && e.code === "auth",
  );
  assert.equal(count(a.calls, "submit"), 1);
  assert.ok(a.diags.some((d) => d.name === "login-rejected"));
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

test("sin aprobación: diagnóstico login-timeout", async () => {
  const s = setup({ approve: false });
  await loginWithCredentials(s.ui, CREDS, s.deps).catch(() => null);
  assert.ok(s.diags.some((d) => d.name === "login-timeout"));
});

test("el ARIA de los diagnósticos no incluye el valor de documento ni clave", async () => {
  const aria = `- textbox "Número de documento": ${CREDS.document}\n- textbox "Clave": ${CREDS.password}`;
  const s = setup({ messages: "Usuario o clave incorrectos", aria });
  await loginWithCredentials(s.ui, CREDS, s.deps).catch(() => null);
  const all = JSON.stringify(s.diags);
  assert.ok(s.diags.length > 0);
  assert.ok(!all.includes(CREDS.document));
  assert.ok(!all.includes(CREDS.password));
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
  assert.equal(classifySanLoginText("Revisa los datos introducidos"), "auth");
  assert.equal(classifySanLoginText("¿Olvidaste tu clave? Recuperar clave no válida"), null);
  assert.equal(classifySanLoginText("¿Olvidaste tu clave?\nDocumento incorrecto"), "auth");
});

test("classifySanLoginText: ayuda por oración, no por línea", () => {
  assert.equal(classifySanLoginText("Clave incorrecta. ¿Has olvidado tu clave?"), "auth");
  assert.equal(classifySanLoginText("Si tu acceso está bloqueado, recupéralo aquí"), null);
  assert.equal(classifySanLoginText("¿Has olvidado tu clave?"), null);
  assert.equal(classifySanLoginText("Recupera tu clave"), null);
  assert.equal(classifySanLoginText("Introduce tu NIF, NIE o pasaporte"), null);
  assert.equal(classifySanLoginText("Acceso bloqueado. Recupéralo aquí"), "blocked");
  assert.equal(classifySanLoginText("¡Datos erróneos! ¿Has olvidado tu clave?"), "auth");
});

test("pickOption: igualdad primero; prefijo solo si es único", () => {
  assert.equal(pickOption(["NIF", "NIF extranjero", "NIE"], "nif"), "NIF");
  assert.equal(pickOption(["Pasaporte", "NIE"], "Pasap"), "Pasaporte");
  assert.equal(pickOption(["NIF empresa", "NIF persona"], "NIF"), null);
  assert.equal(pickOption(["NIE"], ""), null);
  assert.equal(pickOption(["NIE"], "NIF"), null);
});

test("mentionsManyDocTypes: una sola opción no; varias (opciones ocultas) sí", () => {
  assert.equal(mentionsManyDocTypes("NIE"), false);
  assert.equal(mentionsManyDocTypes("Documento NIE"), false);
  assert.equal(mentionsManyDocTypes("NIE NIF CIF Pasaporte Usuario"), true);
  assert.equal(mentionsManyDocTypes("NIF\nNIE"), true);
});

test("ariaComboboxChildTexts: hijos directos del combobox, sin su nombre", () => {
  const snap = [
    '- combobox "Documento seleccionado NIF":',
    "  - paragraph: NIE",
    '  - paragraph "Pasaporte"',
    "  - text: CIF",
    "  - generic:",
    "    - paragraph: Usuario",
    "- paragraph: NIF",
  ].join("\n");
  assert.deepEqual(ariaComboboxChildTexts(snap), ["NIE", "Pasaporte", "CIF"]);
  assert.deepEqual(ariaComboboxChildTexts('- combobox "Documento seleccionado NIF"'), []);
  assert.deepEqual(ariaComboboxChildTexts("- textbox"), []);
});

test("docOptionsIn: solo opciones conocidas y sin repetidos", () => {
  assert.deepEqual(docOptionsIn(["nie", "NIE", "Otra cosa"]), ["nie"]);
  assert.deepEqual(docOptionsIn(["NIF", "NIE"]), ["NIF", "NIE"]);
  assert.deepEqual(docOptionsIn(["NIF NIE CIF Pasaporte"]), []);
});

test("diagnóstico del tipo no verificado: meta con fuentes y html del combobox redactado", async () => {
  const s = setup({ selected: "NIE" });
  const html: (string | undefined)[] = [];
  s.ui.comboHtml = async () => `<div>${CREDS.document}</div>`;
  s.ui.docTypeSource = () => "aria-children";
  s.ui.docTypeAriaName = () => "NIF";
  s.ui.docTypeRenderedText = () => "NIE";
  s.deps.saveDiag = async (name, i) => {
    html.push(i.html);
    s.diags.push({ name, meta: i.meta, screenshot: i.screenshot, aria: i.aria });
    return "x";
  };
  await assert.rejects(loginWithCredentials(s.ui, CREDS, s.deps), (e) => e instanceof BankSyncError);
  assert.equal(s.diags[0].meta.source, "aria-children");
  assert.equal(s.diags[0].meta.ariaName, "NIF");
  assert.equal(s.diags[0].meta.renderedText, "NIE");
  assert.ok(html[0] !== undefined && !html[0].includes(CREDS.document));
});
