import { CheckCircle2, TriangleAlert } from "lucide-react";
import {
  formatDayMonth,
  reconciliationSourceLabel,
  type AccountReconciliation,
} from "@/lib/balance-reconciliation";
import { formatMoney, formatSignedMoney } from "@/lib/money";

/** Línea «Banco … · App … · Diferencia …» de la conciliación (#116). */
export function ReconciliationLine({
  reconciliation: r,
  currency,
  compact,
}: {
  reconciliation: AccountReconciliation;
  currency: string;
  compact?: boolean;
}) {
  const text = `${reconciliationSourceLabel(r.source)}: ${formatMoney(r.bankMinor, currency)} al ${formatDayMonth(r.asOf)} · App: ${formatMoney(r.appMinor, currency)} · Diferencia ${formatSignedMoney(r.diffMinor, currency)}`;

  if (r.diffMinor === 0) {
    return (
      <p className="flex items-center gap-1 text-xs text-muted-foreground">
        <CheckCircle2 aria-hidden="true" className="size-3.5 shrink-0" />
        <span>{text}</span>
      </p>
    );
  }
  return (
    <div
      role="status"
      className="flex w-fit max-w-full items-start gap-1.5 rounded-md border border-amber-500/50 bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:text-amber-400"
    >
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <div className="flex flex-col">
        {!compact && <span className="font-medium">El saldo de la app no calza con el banco.</span>}
        <span>{text}</span>
      </div>
    </div>
  );
}
