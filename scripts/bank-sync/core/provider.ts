// Contrato de un proveedor de bank-sync (solo tipos).
//
// Cómo agregar un proveedor:
//   1. Crear `providers/<id>/index.ts` que exporte `create<X>Provider(): BankProvider`
//      (una instancia nueva por corrida; puede guardar estado de sesión en su closure).
//   2. Poner los normalizadores puros en `providers/<id>/parse.ts`, con tests y fixtures
//      sanitizadas en `providers/<id>/fixtures/`.
//   3. Reemplazar el `null` de su entrada en `core/registry.ts`.
// Reglas: máximo 1 intento de login por corrida. Sin bypass de 2FA ni captcha.
import type { BrowserContext, Page } from "playwright";
import type { BankSyncProviderId } from "../../../src/lib/transaction-source.ts";

export type ProviderId = BankSyncProviderId; // "fake" | "falabella" | "bancochile" | "wise" | "santander-es"
export type DateRange = { from: string; to: string }; // inclusivo, YYYY-MM-DD
export type ExternalAccountKind = "checking" | "savings" | "credit_card" | "wallet";
export type ExternalAccount = {
  /** Identificador estable (p. ej. tipo + últimos 4). NUNCA el número completo (el core rechaza ≥ 9 dígitos seguidos). */
  ref: string;
  name: string;
  kind: ExternalAccountKind;
  currency: string; // ISO-4217
};
export type ExternalMovement = {
  /** Id del banco o, si no hay, hash estable de fecha|monto|glosa|índice del día. Estable entre corridas. */
  externalId: string;
  date: string; // YYYY-MM-DD (fecha contable)
  amountMinor: bigint; // > 0, unidades menores de la moneda de la cuenta
  direction: "in" | "out";
  description: string; // glosa normalizada (espacios colapsados, mayúsculas)
  status: "posted" | "pending";
  counterparty?: { name?: string; accountRef?: string };
  /** Compras en cuotas: el movimiento de compra (current = 1) debe traer el monto TOTAL de la compra. */
  installments?: { current: number; total: number };
  /**
   * Monto exacto de la OTRA pata de una transferencia entre monedas, cuando el proveedor lo conoce
   * (p. ej. Wise: 1.200.000 CLP pagados por un envío que llegó como 1.000 EUR).
   * Valor absoluto (> 0) en unidades menores de `currency`; `currency` ≠ moneda de esta cuenta.
   * Evidencia fuerte para emparejar transferencias. Nunca se persiste.
   */
  counterAmount?: { amountMinor: bigint; currency: string };
  /** Si viene, el motor manda el movimiento a `review` con este motivo (tras validar y descartar existentes). Nunca se persiste. */
  reviewReason?: string;
  raw?: unknown; // solo para --capture; nunca se persiste
};
export type Credentials = Readonly<Record<string, string | undefined>>;
export type ProviderParamSpec = {
  name: string; // clave en Credentials, p. ej. "rut"
  flag: string; // "--rut" (sin short flags)
  env?: string; // "FALABELLA_RUT"
  secret: boolean; // se enmascara siempre; prompt oculto; advertencia si llega por argumento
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
  /** true si el usuario ve el navegador (--headful o --connect): se puede esperar un paso manual. */
  readonly headful: boolean;
  /** true con --connect: el navegador es el Chrome del usuario (sesiones y desafíos los maneja él). */
  readonly connected: boolean;
  readonly includePending: boolean;
  readonly log: Logger;
  readonly capture: Capture;
  /** Registra PII (nombre del titular, RUT, números de cuenta) para enmascararla en logs y capturas. */
  redact(...values: string[]): void;
  /** Navegador Playwright perezoso, una instancia por corrida. El core lo cierra (y guarda la sesión con --save-session). */
  browser(): Promise<BrowserSession>;
  /** Pausa aleatoria entre minMs y maxMs (por defecto 800–2000 ms). */
  humanPause(minMs?: number, maxMs?: number): Promise<void>;
  /** Espera un paso manual (2FA, Mi Pass, captcha en --headful) consultando `done` cada pollMs. Al vencer lanza BankSyncError("second_factor"). */
  waitForHuman(opts: {
    message: string;
    done: () => Promise<boolean>;
    timeoutMs?: number;
    pollMs?: number;
  }): Promise<void>;
};
export type ProviderNote = {
  date: string | null; // YYYY-MM-DD o null
  summary: string; // montos y tipo, sin nombres. P. ej. "1.800,00 EUR (2.160.000 CLP) · TRANSFER"
  reason: string; // motivo en español
};
export interface BankProvider {
  readonly id: ProviderId;
  readonly label: string; // "Banco Falabella"
  readonly usesBrowser: boolean; // true → el core aplica humanPause entre cuentas
  readonly params: readonly ProviderParamSpec[];
  login(ctx: ProviderContext, creds: Credentials): Promise<void>;
  listAccounts(ctx: ProviderContext): Promise<ExternalAccount[]>;
  fetchMovements(
    ctx: ProviderContext,
    account: ExternalAccount,
    range: DateRange,
  ): Promise<ExternalMovement[]>;
  /** Actividades que el proveedor no importó o mandó a revisión, para listarlas en el resumen */
  notes?(): readonly ProviderNote[];
}
export type ProviderFactory = () => BankProvider;
