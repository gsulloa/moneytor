// Contrato de un proveedor de bank-sync (solo tipos).
//
// Cómo agregar un proveedor:
//   1. Crear `providers/<id>/index.ts` que exporte `create<X>Provider(): BankProvider`
//      (una instancia nueva por corrida; puede guardar estado de sesión en su closure).
//   2. Poner los normalizadores puros en `providers/<id>/parse.ts`, con tests y fixtures
//      con valores inventados en `providers/<id>/fixtures/`.
//   3. Reemplazar el `null` de su entrada en `core/registry.ts`.
// Reglas: máximo 1 intento de login por corrida. Sin bypass de 2FA ni captcha.
import type { BrowserContext, Page } from "playwright";

import type { BankBalanceReport } from "../../../src/lib/balance-reconciliation.ts";
import type { Diagnostics } from "./diagnostics.ts";
import type { HumanWaitKind } from "./events.ts";

import type { DateRange, ExternalAccount, ExternalMovement, ProviderId } from "../../../src/lib/sync-engine/types.ts";
export type {
  DateRange,
  ExternalAccount,
  ExternalAccountKind,
  ExternalMovement,
  ProviderId,
} from "../../../src/lib/sync-engine/types.ts";
export type { BankBalanceReport } from "../../../src/lib/balance-reconciliation.ts";
export type Credentials = Readonly<Record<string, string | undefined>>;
export type ProviderParamSpec = {
  name: string; // clave en Credentials, p. ej. "rut"
  flag: string; // "--rut" (sin short flags)
  env?: string; // "FALABELLA_RUT"
  secret: boolean; // se oculta siempre en la salida; prompt oculto; advertencia si llega por argumento
  required: boolean;
  prompt?: string; // si falta y es obligatorio, se pregunta (oculto si secret) cuando hay TTY
  description: string; // para --help
};
export type Logger = {
  info(m: string): void;
  warn(m: string): void;
  error(m: string): void;
  debug(m: string): void;
};
export type Capture = {
  readonly enabled: boolean;
  save(name: string, data: unknown, format?: "json" | "html" | "text"): Promise<void>;
};
export type BrowserSession = { context: BrowserContext; page: Page };
export type ProviderContext = {
  readonly providerId: ProviderId;
  readonly range: DateRange;
  /** true si el usuario ve el navegador (--headful, --connect o --launch-chrome): se puede esperar un paso manual. */
  readonly headful: boolean;
  /** true con --connect: el navegador es el Chrome del usuario (sesiones y desafíos los maneja él). */
  readonly connected: boolean;
  /** true con --launch-chrome: el script abrió el Google Chrome instalado (perfil dedicado, ventana visible) y el usuario inicia sesión a mano ahí. */
  readonly launchedChrome?: boolean;
  readonly includePending: boolean;
  /** true si se cargó una sesión guardada (--save-session con archivo existente; no con --connect) */
  readonly restoredSession?: boolean;
  readonly log: Logger;
  readonly capture: Capture;
  /** Diagnóstico siempre activo para fallos previos al login (.bank-sync/diagnostics/). */
  readonly diagnostics?: Diagnostics;
  /** mtime del archivo de sesión restaurado (no se lee su contenido); null/undefined si no hay. */
  readonly restoredSessionSavedAt?: Date | null;
  /** Registra secretos obtenidos durante la corrida (tokens, firmas) para que nunca aparezcan en logs, capturas ni diagnósticos. Los params `secret` se registran solos. */
  secret(...values: string[]): void;
  /** Navegador Playwright perezoso, una instancia por corrida. El core lo cierra (y guarda la sesión con --save-session). */
  browser(): Promise<BrowserSession>;
  /** Pausa aleatoria entre minMs y maxMs (por defecto 800–2000 ms). */
  humanPause(minMs?: number, maxMs?: number): Promise<void>;
  /** Prompt oculto en la terminal; solo existe con TTY y sin --json-events. Los proveedores lo usan perezosamente (p. ej. clave solo si la sesión expiró) y registran el valor con secret(). */
  promptHidden?(question: string): Promise<string>;
  /** Prompt de texto visible (datos no secretos); misma disponibilidad que promptHidden. */
  promptText?(question: string): Promise<string>;
  /** Espera un paso manual (2FA, Mi Pass, captcha en --headful) consultando `done` cada pollMs. Al vencer lanza BankSyncError("second_factor"). */
  waitForHuman(opts: {
    message: string;
    done: () => Promise<boolean>;
    timeoutMs?: number;
    pollMs?: number;
    /** Tipo de paso manual (por defecto "manual"); lo usan los eventos de --json-events. */
    kind?: HumanWaitKind;
  }): Promise<void>;
};
export type ProviderNote = {
  date: string | null; // YYYY-MM-DD o null
  summary: string; // montos y tipo, sin nombres. P. ej. "1.800,00 EUR (2.160.000 CLP) · TRANSFER"
  reason: string; // motivo en español
};
/** Saldo real que el proveedor vio de una cuenta externa (#116). */
export type ProviderBalance = {
  ref: string; // ExternalAccount.ref
  asOf?: string; // YYYY-MM-DD si el banco fecha el saldo; si falta, "hoy" de la corrida (solo si --to es hoy)
  report: BankBalanceReport;
};
export interface BankProvider {
  readonly id: ProviderId;
  readonly label: string; // "Banco Falabella"
  readonly usesBrowser: boolean; // true → el core aplica humanPause entre cuentas
  readonly params: readonly ProviderParamSpec[];
  /** Ventana por defecto cuando no hay --from: "since-last-import" = último movimiento importado de las cuentas enlazadas menos 3 días (tope 365). */
  readonly defaultWindow?: "since-last-import";
  /** El banco cambia sus ids entre sesiones: el motor deduplica además contra lo ya guardado por este mismo proveedor
   *  (misma cuenta, fecha, monto y glosa, por multiconjunto; paso 3s). */
  readonly fuzzySameSourceDedupe?: true;
  login(ctx: ProviderContext, creds: Credentials): Promise<void>;
  listAccounts(ctx: ProviderContext): Promise<ExternalAccount[]>;
  fetchMovements(
    ctx: ProviderContext,
    account: ExternalAccount,
    range: DateRange,
  ): Promise<ExternalMovement[]>;
  /** Actividades que el proveedor no importó o mandó a revisión, para listarlas en el resumen */
  notes?(): readonly ProviderNote[];
  /** Avisos no fatales de la corrida (p. ej. datos que el banco aún no publica); van al resumen y no cambian la salida. */
  warnings?(): readonly string[];
  /** Saldos reales que el proveedor ya vio en esta corrida (sin navegar de más). Se leen después de fetchMovements. */
  balances?(): readonly ProviderBalance[];
}
export type ProviderFactory = () => BankProvider;
