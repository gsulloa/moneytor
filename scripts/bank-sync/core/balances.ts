// Saldos informados por el banco (#116): planificación y render puros. Sin base de datos.
// Sin literales BigInt (usar BigInt(n)).
import { createHash } from "node:crypto";
import { formatDayMonth, snapshotBalanceMinor } from "../../../src/lib/balance-reconciliation.ts";
import { formatMoney, formatSignedMoney } from "../../../src/lib/money.ts";
import { isValidIsoDate } from "../../../src/lib/transactions.ts";
import type { LinkedAccount } from "./engine.ts";
import type { BankProvider, DateRange, ProviderBalance, ProviderId } from "./provider.ts";

export type PlannedSnapshot = {
  accountId: string;
  accountName: string;
  currency: string;
  externalRef: string;
  asOf: string;
  balanceMinor: bigint;
};
export type ComparedSnapshot = PlannedSnapshot & { appMinor: bigint; diffMinor: bigint };

const ZERO = BigInt(0);
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Lee los saldos del proveedor en modo best-effort: si el lector lanza, devuelve [] y avisa
 * (sin el mensaje del error, que podría traer datos sensibles). Nunca altera la salida.
 */
export function readProviderBalances(
  provider: Pick<BankProvider, "label" | "balances">,
  warn: (message: string) => void,
): readonly ProviderBalance[] {
  if (!provider.balances) return [];
  try {
    return provider.balances();
  } catch (err) {
    const kind = err instanceof Error ? err.name : "error";
    warn(`No se pudieron leer los saldos de ${provider.label} (${kind}): se sigue sin saldos del banco.`);
    return [];
  }
}

export function planBalanceSnapshots(input: {
  balances: readonly ProviderBalance[];
  linked: readonly LinkedAccount[];
  range: DateRange;
  today: string;
}): { snapshots: PlannedSnapshot[]; skipped: string[] } {
  const { balances, linked, range, today } = input;
  const snapshots: PlannedSnapshot[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  let toWarned = false;
  for (const b of balances) {
    const link = linked.find((l) => l.externalRef === b.ref);
    if (!link) continue; // cuentas sin enlace no se consultan
    if (seen.has(b.ref)) {
      skipped.push(`Saldo repetido para ${b.ref}: se usa el primero`);
      continue;
    }
    seen.add(b.ref);
    const asOf = b.asOf ?? today;
    if (b.asOf === undefined && range.to !== today) {
      if (!toWarned) {
        skipped.push("Saldos del banco omitidos: --to no es hoy (el saldo informado es el de hoy).");
        toWarned = true;
      }
      continue;
    }
    if (b.asOf !== undefined && (!isValidIsoDate(b.asOf) || b.asOf > today)) {
      skipped.push(`Saldo de ${b.ref} omitido: la fecha ${b.asOf} no es válida o es futura.`);
      continue;
    }
    const balanceMinor = snapshotBalanceMinor(b.report);
    if (balanceMinor > MAX_SAFE || balanceMinor < -MAX_SAFE) {
      skipped.push(`Saldo de ${b.ref} omitido: el monto es demasiado grande.`);
      continue;
    }
    snapshots.push({
      accountId: link.accountId,
      accountName: link.accountName,
      currency: link.currency,
      externalRef: b.ref,
      asOf,
      balanceMinor,
    });
  }
  return { snapshots, skipped };
}

export function renderBalanceSnapshots(
  rows: readonly PlannedSnapshot[] | readonly ComparedSnapshot[],
  opts: { compared: boolean },
): string {
  if (rows.length === 0) return "";
  const lines = ["Saldos informados por el banco:"];
  for (const r of rows) {
    let line = `${r.accountName}: ${formatMoney(Number(r.balanceMinor), r.currency)} al ${formatDayMonth(r.asOf)}`;
    if (opts.compared && "diffMinor" in r) {
      line += ` · App: ${formatMoney(Number(r.appMinor), r.currency)} · Diferencia ${formatSignedMoney(Number(r.diffMinor), r.currency)}`;
      if (r.diffMinor !== ZERO) line = `AVISO ${line}`;
    }
    lines.push(`  ${line}`);
  }
  return lines.join("\n");
}

/** Huellas de las diferencias ≠ 0 (sin fecha: una diferencia que se mantiene no se re-notifica). */
export function balanceDiffFingerprints(
  provider: ProviderId,
  rows: readonly ComparedSnapshot[],
): string[] {
  const out = new Set<string>();
  for (const r of rows) {
    if (r.diffMinor === ZERO) continue;
    out.add(
      createHash("sha256")
        .update(`${provider}|${r.externalRef}|${r.diffMinor}`)
        .digest("hex")
        .slice(0, 16),
    );
  }
  return [...out].sort();
}
