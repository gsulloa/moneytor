// Login automático de Santander España (solo --launch-chrome y solo si la sesión expiró). Un intento:
// escribe con pressSequentially vía el puerto, un clic en el botón de acceso y espera Santander Key. Nunca
// teclado, nunca reintenta. Lógica pura sobre `SanLoginUi`. Ningún log ni diagnóstico incluye documento ni clave.
import { glosaKey, normalizeDescription } from "../../../../src/lib/sync-engine/text.ts";
import { safeUrlPath } from "../../core/diagnostics.ts";
import type { DiagnosticMeta } from "../../core/diagnostics.ts";
import { BankSyncError } from "../../core/errors.ts";
import type { Logger, ProviderContext } from "../../core/provider.ts";
import { SAN_LOGIN, SAN_MSG, SAN_TIMEOUTS } from "./config.ts";

export type SanLoginField = "docType" | "document" | "password" | "submit";

export interface SanLoginUi {
  /** Espera hasta timeoutMs a que aparezca la clave y devuelve qué campos están visibles. Nunca lanza. */
  findForm(timeoutMs: number): Promise<Record<SanLoginField, boolean>>;
  /** Elige la opción cuyo texto normalizado sea igual (o empiece por) value. Nunca lanza; false si no pudo. */
  selectDocType(value: string, timeoutMs: number): Promise<boolean>;
  /** Texto de la opción seleccionada ahora en el selector del tipo de documento; null si no se puede leer. Nunca lanza. */
  selectedDocType(): Promise<string | null>;
  /** Fuente de la última lectura de selectedDocType (aria-children | rendered-text | aria-name | select | input). Opcional. */
  docTypeSource?(): string | null;
  /** Tipo según el nombre accesible en la última lectura (puede estar desactualizado); null si no hay. Opcional. */
  docTypeAriaName?(): string | null;
  /** Tipo según el texto renderizado y expuesto del combobox en la última lectura; null si no hay. Opcional. */
  docTypeRenderedText?(): string | null;
  /** HTML saneado (sin valores, máx. 4 KB) del combobox del tipo de documento. Opcional; nunca lanza. */
  comboHtml?(): Promise<string>;
  /** click + pressSequentially(value, { delay: 90 }). Nunca lanza; false si no pudo. */
  typeInto(field: "document" | "password", value: string, timeoutMs: number): Promise<boolean>;
  /** Un único clic en el botón de acceso. Nunca lanza; false si no pudo. */
  submit(timeoutMs: number): Promise<boolean>;
  /** Textos de [role=alert] y [aria-live] (mensajes de error del login). Nunca lanza. */
  loginMessages(): Promise<string>;
  ariaSnapshot(): Promise<string>;
  /** Textos visibles con su caja en la zona bajo el combobox (HTML mínimo, sin valores). Opcional; nunca lanza. */
  popupHtml?(): Promise<string>;
  screenshot(): Promise<Uint8Array | null>;
  url(): string;
}

export type SanCreds = { docType: string; document: string; password: string };

/**
 * Deduce el tipo de documento del formato (ignora espacios, guiones y puntos): X/Y/Z + 7 dígitos + letra → NIE;
 * 8 dígitos + letra → NIF. Cualquier otro formato (pasaportes, etc.) es ambiguo: devuelve null y se pregunta.
 */
export function inferDocType(document: string): "NIE" | "NIF" | null {
  const d = document.replace(/[\s.-]+/g, "").toUpperCase();
  if (/^[XYZ]\d{7}[A-Z]$/.test(d)) return "NIE";
  if (/^\d{8}[A-Z]$/.test(d)) return "NIF";
  return null;
}

/** true si el tipo explícito contradice la deducción evidente (NIE vs NIF; «DNI» cuenta como NIF). */
export function docTypeContradicts(docType: string, document: string): boolean {
  const inferred = inferDocType(document);
  if (!inferred) return false;
  const k = glosaKey(docType);
  const asked = k === "DNI" || k.startsWith("DNI ") ? "NIF" : k.startsWith("NIE") ? "NIE" : k.startsWith("NIF") ? "NIF" : null;
  return asked !== null && asked !== inferred;
}

/** Tipo elegido a partir del nombre accesible del combobox («Documento seleccionado NIE» → «NIE»); null si no hay sufijo. */
export function docTypeFromAccessibleName(name: string): string | null {
  if (!SAN_LOGIN.docTypeSelectedPrefix.test(name)) return null;
  const rest = name.replace(SAN_LOGIN.docTypeSelectedPrefix, "").trim();
  return rest === "" ? null : rest;
}

/**
 * Textos de los hijos directos del combobox en un snapshot ARIA (`- paragraph: X`, `- text: X`, `- generic: X`
 * o `- paragraph "X"`). Ignora la línea del propio combobox (su nombre) y cualquier otro rol.
 */
export function ariaComboboxChildTexts(snapshot: string): string[] {
  const lines = snapshot.split("\n");
  const start = lines.findIndex((l) => /^\s*- combobox\b/.test(l));
  if (start < 0) return [];
  const base = /^(\s*)/.exec(lines[start])?.[1].length ?? 0;
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === "") continue;
    const indent = /^(\s*)/.exec(line)?.[1].length ?? 0;
    if (indent <= base) break;
    if (indent !== base + 2) continue;
    const m = /^\s*- (?:paragraph|text|generic)\b(?:\s+"((?:[^"\\]|\\.)*)")?(?:\s+\[[^\]]*\])*\s*:?\s*(.*)$/.exec(line);
    if (!m) continue;
    const raw = m[1] ?? m[2].replace(/^"(.*)"$/, "$1");
    const text = raw.replace(/\\(.)/g, "$1").replace(/\s+/g, " ").trim();
    if (text !== "") out.push(text);
  }
  return out;
}

/** Textos que calzan exactamente (normalizados) con una opción conocida, sin repetidos. */
export function docOptionsIn(texts: string[]): string[] {
  const seen = new Map<string, string>();
  for (const t of texts) {
    const k = glosaKey(t);
    if (SAN_LOGIN.docOptions.some((o) => glosaKey(o) === k) && !seen.has(k)) seen.set(k, t.trim());
  }
  return [...seen.values()];
}

/** ¿La lectura nombra varios tipos de documento conocidos (p. ej. incluye las opciones ocultas del desplegable)? */
export function mentionsManyDocTypes(text: string): boolean {
  const k = ` ${glosaKey(text)} `;
  return SAN_LOGIN.docOptions.filter((o) => k.includes(` ${glosaKey(o)} `)).length > 1;
}

/** Minúsculas y sin tildes (para los patrones de ayuda). */
function plain(s: string): string {
  return s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

/**
 * Clasifica los mensajes de error del formulario tras enviar. Se separa por oración (. ! ? ¿ ¡ y saltos de línea) y se
 * descartan solo las oraciones de ayuda: «Clave incorrecta. ¿Has olvidado tu clave?» sigue siendo un error.
 */
export function classifySanLoginText(text: string): "auth" | "blocked" | null {
  let auth = false;
  for (const sentence of text.split(/[.!?¿¡\n]+/)) {
    if (SAN_LOGIN.helpText.test(plain(sentence))) continue;
    const t = normalizeDescription(sentence);
    if (/BLOQUEAD|ACCESO (?:HA SIDO )?SUSPENDIDO/.test(t)) return "blocked";
    if (/INCORRECT|ERRONE|NO (?:ES |SON )?VALID|REVISA (?:LOS|TUS) DATOS|NO COINCID/.test(t)) auth = true;
  }
  return auth ? "auth" : null;
}

/**
 * Elige la opción cuya clave normalizada sea igual a la pedida; si no hay, la única que empiece por ella.
 * Con varias opciones que empiezan igual y ninguna igual, null (ambiguo: no se adivina).
 */
export function pickOption(options: string[], value: string): string | null {
  const want = glosaKey(value);
  if (want === "") return null;
  const keyed = options.map((o) => ({ o, k: glosaKey(o) }));
  const exact = keyed.find((x) => x.k === want);
  if (exact) return exact.o;
  const prefixed = keyed.filter((x) => x.k.startsWith(want));
  return prefixed.length === 1 ? prefixed[0].o : null;
}

export type SanLoginDeps = {
  log: Logger;
  pause: () => Promise<void>;
  waitForHuman: ProviderContext["waitForHuman"];
  saveDiag: (
    name: string,
    input: { aria: string; screenshot: Uint8Array | null; meta: DiagnosticMeta; html?: string },
  ) => Promise<string | null>;
  /** isGlobalPosition(ui.url()) */
  isLoggedIn: () => boolean;
};

export async function loginWithCredentials(
  ui: SanLoginUi,
  creds: SanCreds,
  deps: SanLoginDeps,
): Promise<void> {
  const T = SAN_TIMEOUTS;
  // El ARIA puede traer el valor de los textboxes: se reemplazan documento y clave antes de guardarlo.
  const redact = (text: string): string => {
    let out = text;
    for (const v of [creds.password, creds.document]) if (v) out = out.split(v).join("***");
    return out;
  };
  const diag = async (
    name: string,
    withShot: boolean,
    meta: DiagnosticMeta,
    htmlParts: ("popup" | "combo")[] = [],
  ) => {
    const parts: string[] = [];
    if (htmlParts.includes("popup") && ui.popupHtml) parts.push(await ui.popupHtml());
    if (htmlParts.includes("combo") && ui.comboHtml) parts.push(await ui.comboHtml());
    const html = redact(parts.filter((p) => p !== "").join("\n"));
    return deps.saveDiag(name, {
      aria: redact(await ui.ariaSnapshot()),
      ...(html !== "" ? { html } : {}),
      screenshot: withShot ? await ui.screenshot() : null,
      meta: { ...meta, path: safeUrlPath(ui.url()) },
    });
  };
  const formMissing = async (step: string, withShot: boolean, found?: string[]): Promise<never> => {
    const path = await diag("login-form-missing", withShot, { step, found: found ?? [] });
    throw new BankSyncError(
      "provider",
      SAN_MSG.loginFormMissing + (path ? ` Diagnóstico: ${path}` : ""),
    );
  };

  const found = await ui.findForm(T.loginForm);
  if (!found.document || !found.password || !found.submit || !found.docType) {
    const visible = (Object.keys(found) as SanLoginField[]).filter((k) => found[k]);
    return formMissing("form", true, visible);
  }
  if (docTypeContradicts(creds.docType, creds.document)) {
    deps.log.warn(
      `Santander: el tipo de documento «${creds.docType}» no parece corresponder al formato del documento (${inferDocType(creds.document)}). Se respeta el indicado.`,
    );
  }
  const selected = await ui.selectDocType(creds.docType, T.loginField);
  const want = glosaKey(creds.docType);
  const got = selected ? glosaKey((await ui.selectedDocType()) ?? "") : "";
  const ariaName = selected ? (ui.docTypeAriaName?.() ?? null) : null;
  const renderedText = selected ? (ui.docTypeRenderedText?.() ?? null) : null;
  if (ariaName !== null && got !== "" && glosaKey(ariaName) !== got) {
    deps.log.info("Santander: el nombre accesible del selector no coincide con el valor mostrado; se usa el mostrado.");
  }
  if (!selected) {
    // El popup queda abierto: el ARIA (con documento/clave redactados) muestra qué opciones hay.
    await diag("login-doc-options", true, { step: "docType" }, ["popup", "combo"]);
    throw new BankSyncError("provider", SAN_MSG.loginDocType);
  }
  if (got === "" || want === "" || got !== want) {
    await diag(
      "login-doc-type",
      true,
      {
        step: "docType-verify",
        verified: got !== "",
        want,
        got,
        source: ui.docTypeSource?.() ?? "",
        ...(ariaName !== null ? { ariaName: glosaKey(ariaName) } : {}),
        ...(renderedText !== null ? { renderedText: renderedText.split("|").map(glosaKey).join("|") } : {}),
      },
      ["combo"],
    );
    throw new BankSyncError("provider", SAN_MSG.loginDocTypeUnverified);
  }
  await deps.pause();
  if (!(await ui.typeInto("document", creds.document, T.loginField))) {
    return formMissing("document", false);
  }
  await deps.pause();
  if (!(await ui.typeInto("password", creds.password, T.loginField))) {
    return formMissing("password", false);
  }
  await deps.pause();
  if (!(await ui.submit(T.loginField))) {
    throw new BankSyncError("provider", SAN_MSG.loginSubmitFailed);
  }
  // A partir de aquí no se vuelve a escribir ni a pulsar nada. Se vigilan en paralelo (cada sondeo):
  // la posición global (éxito tras SCA), un mensaje de error/bloqueo del login y el tiempo de Santander Key.
  try {
    await deps.waitForHuman({
      message: SAN_MSG.santanderKey,
      kind: "second_factor",
      timeoutMs: T.santanderKey,
      done: async () => {
        if (deps.isLoggedIn()) return true;
        const messages = await ui.loginMessages();
        const c = classifySanLoginText(messages);
        if (c !== null) {
          await diag("login-rejected", true, { verdict: c });
          throw new BankSyncError(c === "blocked" ? "blocked" : "auth", c === "blocked" ? SAN_MSG.loginBlocked : SAN_MSG.loginAuth);
        }
        return false;
      },
    });
  } catch (e) {
    if (e instanceof BankSyncError && e.code === "second_factor") {
      await diag("login-timeout", true, { step: "santanderKey" });
    }
    throw e;
  }
  deps.log.info("Santander: sesión iniciada con tus credenciales.");
}
