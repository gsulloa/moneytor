// Contrato de datos del motor de sincronización (compartido por la CLI de bank-sync y el importador web). Solo tipos.
import type { BankSyncProviderId } from "../transaction-source.ts";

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
  /**
   * El proveedor sabe que es un traspaso entre cuentas del mismo titular (p. ej. Santander: la
   * contraparte de la glosa coincide con el titular). Cuenta como glosa de transferencia y, si no
   * aparece la otra pata, el motor lo manda a revisión (`own_transfer_unmatched`). Nunca se persiste.
   */
  ownTransfer?: true;
  raw?: unknown; // solo para --capture; nunca se persiste
};
