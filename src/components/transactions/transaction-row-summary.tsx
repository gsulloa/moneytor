import { ArrowLeftRight, CircleEllipsis, ReceiptText } from "lucide-react";
import Link from "next/link";
import { CategoryIcon } from "@/components/categories/category-icon";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { formatMoney } from "@/lib/money";
import { reversalBadge } from "@/lib/reversals";
import { sourceLabel } from "@/lib/transaction-source";
import {
  buildMovimientosHref,
  formatTransactionDate,
  transferLegs,
  type TransactionListItem,
} from "@/lib/transactions";

export function amountDisplay(t: TransactionListItem): { text: string; className: string } {
  const currency = t.account.currency;
  if (t.type === "income") {
    return {
      text: `+${formatMoney(t.amountMinor, currency)}`,
      className: "text-income",
    };
  }
  if (t.type === "expense") {
    return { text: formatMoney(-t.amountMinor, currency), className: "" };
  }
  const legs = transferLegs(t);
  if (legs) {
    const out = formatMoney(legs.from.amountMinor, legs.from.currency);
    const text =
      legs.from.currency !== legs.to.currency
        ? `${out} → ${formatMoney(legs.to.amountMinor, legs.to.currency)}`
        : out;
    return { text, className: "text-muted-foreground" };
  }
  return { text: formatMoney(t.amountMinor, currency), className: "text-muted-foreground" };
}

export function TransactionRowSummary({ transaction: t }: { transaction: TransactionListItem }) {
  const amount = amountDisplay(t);
  const origin = sourceLabel(t.source);
  const isTransfer = t.type === "transfer";
  const legs = transferLegs(t);
  const accountLabel = isTransfer
    ? legs
      ? `${legs.from.accountName} → ${legs.to.accountName}`
      : `${t.account.name} ↔ otra cuenta`
    : t.account.name;
  const rv = t.reversal;
  const badge = reversalBadge(rv);
  const currency = t.account.currency;
  const amountClass = rv?.full
    ? "line-through text-muted-foreground opacity-60"
    : rv?.role === "refund"
      ? "text-muted-foreground"
      : amount.className;
  return (
    <>
      {t.category ? (
        <CategoryIcon icon={t.category.icon} color={t.category.color} />
      ) : (
        <span
          aria-hidden="true"
          className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted"
        >
          {isTransfer ? <ArrowLeftRight className="size-5" /> : <CircleEllipsis className="size-5" />}
        </span>
      )}
      <div className={`min-w-0 flex-1${rv?.full ? " opacity-60" : ""}`}>
        <p className="flex items-center gap-2 truncate font-medium">
          {t.category ? t.category.name : isTransfer ? "Transferencia" : "Sin categoría"}
          {t.category?.archived ? <Badge variant="outline">Archivada</Badge> : null}
          {origin ? <Badge variant="secondary">{origin}</Badge> : null}
          {badge ? <Badge variant="outline">{badge}</Badge> : null}
        </p>
        <p className="truncate text-xs text-muted-foreground">
          {formatTransactionDate(t.occurredAt)} · {accountLabel}
          {t.note ? ` · ${t.note}` : ""}
        </p>
        {rv?.role === "expense" && !rv.full && rv.netMinor !== null ? (
          <p className="truncate text-xs text-muted-foreground">
            Neto {formatMoney(rv.netMinor, currency)} (devuelto {formatMoney(rv.refundedMinor, currency)})
          </p>
        ) : null}
        {rv?.role === "refund" ? (
          rv.expenseId && rv.expenseOccurredAt ? (
            <Link
              href={`${buildMovimientosHref({ accountId: t.account.id, from: rv.expenseOccurredAt, to: rv.expenseOccurredAt })}#tx-${rv.expenseId}`}
              className="text-xs underline underline-offset-2"
            >
              Ver gasto
            </Link>
          ) : (
            <span className="text-xs text-muted-foreground">Sin gasto vinculado</span>
          )
        ) : null}
      </div>
      {t.receiptId ? (
        <Link
          href={`/tickets/${t.receiptId}`}
          aria-label="Ver ticket"
          title="Ver ticket"
          className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
        >
          <ReceiptText aria-hidden="true" />
        </Link>
      ) : null}
      <span className={`font-semibold whitespace-nowrap tabular-nums ${amountClass}`}>
        {amount.text}
      </span>
    </>
  );
}
