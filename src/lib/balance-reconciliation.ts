// #116: conciliación de saldos. Puro (lo corren Next, los scripts y node --test). Sin imports de runtime; sin literales BigInt (usar BigInt(n)).

export type BankBalanceReport =
  | { kind: "balance"; balanceMinor: bigint }
  | { kind: "card"; usedMinor: bigint; availableMinor?: bigint | null; limitMinor?: bigint | null };

/** Saldo con el signo de moneytor (la deuda de una tarjeta es negativa). */
export function snapshotBalanceMinor(r: BankBalanceReport): bigint {
  if (r.kind === "balance") return r.balanceMinor;
  const { availableMinor, limitMinor, usedMinor } = r;
  if (availableMinor != null && limitMinor != null && availableMinor > limitMinor) {
    return availableMinor - limitMinor; // saldo a favor
  }
  return -usedMinor;
}

export type AccountReconciliation = {
  asOf: string; // YYYY-MM-DD
  source: string; // "bank-sync:falabella" | "import:santander-es" | "manual"
  bankMinor: number;
  appMinor: number; // initial + Σ(occurred_at <= asOf)
  diffMinor: number; // app - bank
};

export function buildReconciliation(input: {
  asOf: string | null;
  source: string | null;
  bankMinor: number | null;
  appAtAsOfMinor: number | null;
}): AccountReconciliation | null {
  const { asOf, source, bankMinor, appAtAsOfMinor } = input;
  if (asOf == null || source == null || bankMinor == null || appAtAsOfMinor == null) return null;
  const diff = BigInt(appAtAsOfMinor) - BigInt(bankMinor);
  return { asOf, source, bankMinor, appMinor: appAtAsOfMinor, diffMinor: Number(diff) };
}

export type AdjustPreview = {
  oldInitialMinor: number;
  newInitialMinor: number;
  oldBalanceMinor: number;
  newBalanceMinor: number;
};

export function previewAdjustment(
  input:
    | {
        mode: "snapshot";
        initialMinor: number;
        balanceMinor: number;
        bankMinor: number;
        appAtAsOfMinor: number;
      }
    | { mode: "manual"; initialMinor: number; balanceMinor: number; realMinor: number },
): AdjustPreview {
  const delta =
    input.mode === "snapshot"
      ? BigInt(input.bankMinor) - BigInt(input.appAtAsOfMinor)
      : BigInt(input.realMinor) - BigInt(input.balanceMinor);
  return {
    oldInitialMinor: input.initialMinor,
    newInitialMinor: Number(BigInt(input.initialMinor) + delta),
    oldBalanceMinor: input.balanceMinor,
    newBalanceMinor: Number(BigInt(input.balanceMinor) + delta),
  };
}

/** "2026-11-16" → "16-11" */
export function formatDayMonth(iso: string): string {
  const [, m, d] = iso.split("-");
  return `${d}-${m}`;
}

export function reconciliationSourceLabel(source: string): string {
  return source === "manual" ? "Saldo ingresado" : "Banco";
}
