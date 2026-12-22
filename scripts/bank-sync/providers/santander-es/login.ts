// Login automático de Santander España (solo --launch-chrome y solo si la sesión expiró). Un intento:
// escribe con pressSequentially vía el puerto, un clic en el botón de acceso y espera Santander Key. Nunca
// teclado, nunca reintenta. Lógica pura sobre `SanLoginUi`. Ningún log ni diagnóstico incluye documento ni clave.
import { normalizeDescription } from "../../../../src/lib/sync-engine/text.ts";
import { safeUrlPath } from "../../core/diagnostics.ts";
import type { DiagnosticMeta } from "../../core/diagnostics.ts";
import { BankSyncError } from "../../core/errors.ts";
import type { Logger, ProviderContext } from "../../core/provider.ts";
import { SAN_MSG, SAN_TIMEOUTS } from "./config.ts";

export type SanLoginField = "docType" | "document" | "password" | "submit";

export interface SanLoginUi {
  /** Espera hasta timeoutMs a que aparezca la clave y devuelve qué campos están visibles. Nunca lanza. */
  findForm(timeoutMs: number): Promise<Record<SanLoginField, boolean>>;
  /** Elige la opción cuyo texto normalizado sea igual (o empiece por) value. Nunca lanza; false si no pudo. */
  selectDocType(value: string, timeoutMs: number): Promise<boolean>;
  /** click + pressSequentially(value, { delay: 90 }). Nunca lanza; false si no pudo. */
  typeInto(field: "document" | "password", value: string, timeoutMs: number): Promise<boolean>;
  /** Un único clic en el botón de acceso. Nunca lanza; false si no pudo. */
  submit(timeoutMs: number): Promise<boolean>;
  /** Textos de [role=alert] y [aria-live] (mensajes de error del login). Nunca lanza. */
  loginMessages(): Promise<string>;
  ariaSnapshot(): Promise<string>;
  screenshot(): Promise<Uint8Array | null>;
  url(): string;
}

export type SanCreds = { docType?: string; document: string; password: string };

/** Clasifica los mensajes de error del formulario tras enviar. */
export function classifySanLoginText(text: string): "auth" | "blocked" | null {
  const t = normalizeDescription(text);
  if (/BLOQUEAD|ACCESO (?:HA SIDO )?SUSPENDIDO/.test(t)) return "blocked";
  if (
    /(?:USUARIO|DOCUMENTO|CLAVE|CONTRASENA|DATOS)[^.]{0,60}(?:INCORRECT|ERRONE|NO (?:ES|SON) VALID|NO COINCID)/.test(
      t,
    )
  ) {
    return "auth";
  }
  return null;
}

export type SanLoginDeps = {
  log: Logger;
  pause: () => Promise<void>;
  waitForHuman: ProviderContext["waitForHuman"];
  saveDiag: (
    name: string,
    input: { aria: string; screenshot: Uint8Array | null; meta: DiagnosticMeta },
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
  const formMissing = async (step: string, withShot: boolean, found?: string[]): Promise<never> => {
    const path = await deps.saveDiag("login-form-missing", {
      aria: await ui.ariaSnapshot(),
      screenshot: withShot ? await ui.screenshot() : null,
      meta: { step, found: found ?? [], path: safeUrlPath(ui.url()) },
    });
    throw new BankSyncError(
      "provider",
      SAN_MSG.loginFormMissing + (path ? ` Diagnóstico: ${path}` : ""),
    );
  };

  const found = await ui.findForm(T.loginForm);
  if (!found.document || !found.password || !found.submit || (creds.docType && !found.docType)) {
    const visible = (Object.keys(found) as SanLoginField[]).filter((k) => found[k]);
    return formMissing("form", true, visible);
  }
  if (creds.docType) {
    const ok = await ui.selectDocType(creds.docType, T.loginField);
    if (!ok) {
      await deps.saveDiag("login-doc-type", {
        aria: await ui.ariaSnapshot(),
        screenshot: await ui.screenshot(),
        meta: { step: "docType", path: safeUrlPath(ui.url()) },
      });
      throw new BankSyncError("provider", SAN_MSG.loginDocType);
    }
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
  // A partir de aquí no se vuelve a escribir ni a pulsar nada.
  await deps.waitForHuman({
    message: SAN_MSG.santanderKey,
    kind: "second_factor",
    timeoutMs: T.santanderKey,
    done: async () => {
      if (deps.isLoggedIn()) return true;
      const c = classifySanLoginText(await ui.loginMessages());
      if (c === "blocked") throw new BankSyncError("blocked", SAN_MSG.loginBlocked);
      if (c === "auth") throw new BankSyncError("auth", SAN_MSG.loginAuth);
      return false;
    },
  });
  deps.log.info("Santander: sesión iniciada con tus credenciales.");
}
