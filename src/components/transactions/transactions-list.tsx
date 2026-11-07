import { ArrowLeftRight } from "lucide-react";
import Link from "next/link";
import { CategoryIcon } from "@/components/categories/category-icon";
import { TransactionRowActions } from "@/components/transactions/transaction-row-actions";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { formatMoney } from "@/lib/money";
import {
  buildMovimientosHref,
  formatTransactionDate,
  hasActiveFilters,
  transferLegs,
  type TransactionCursor,
  type TransactionFilters,
  type TransactionListItem,
} from "@/lib/transactions";

function amountDisplay(t: TransactionListItem): { text: string; className: string } {
  const currency = t.account.currency;
  if (t.type === "income") {
    return {
      text: `+${formatMoney(t.amountMinor, currency)}`,
      className: "text-emerald-600 dark:text-emerald-400",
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

export function TransactionsList({
  items,
  filters,
  cursor,
  nextCursor,
}: {
  items: TransactionListItem[];
  filters: TransactionFilters;
  cursor: TransactionCursor | null;
  nextCursor: TransactionCursor | null;
}) {
  if (items.length === 0) {
    const filtered = hasActiveFilters(filters) || cursor !== null;
    return (
      <Card>
        <CardContent className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
          {filtered ? (
            <>
              <p>No hay movimientos con estos filtros.</p>
              <Link href="/movimientos" className={buttonVariants({ variant: "outline", size: "sm" })}>
                Limpiar
              </Link>
            </>
          ) : (
            <p>Aún no tienes movimientos. Registra el primero con «Nuevo movimiento».</p>
          )}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <Card>
        <CardContent>
          <ul className="divide-y">
            {items.map((t) => {
              const amount = amountDisplay(t);
              const isTransfer = t.type === "transfer";
              const legs = transferLegs(t);
              const accountLabel = isTransfer
                ? legs
                  ? `${legs.from.accountName} → ${legs.to.accountName}`
                  : `${t.account.name} ↔ otra cuenta`
                : t.account.name;
              return (
                <li key={t.id} className="flex items-center gap-3 py-2">
                  {t.category ? (
                    <CategoryIcon icon={t.category.icon} color={t.category.color} />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted"
                    >
                      <ArrowLeftRight className="size-5" />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-2 truncate font-medium">
                      {t.category ? t.category.name : "Transferencia"}
                      {t.category?.archived ? <Badge variant="outline">Archivada</Badge> : null}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {formatTransactionDate(t.occurredAt)} · {accountLabel}
                      {t.note ? ` · ${t.note}` : ""}
                    </p>
                  </div>
                  <span className={`font-semibold whitespace-nowrap tabular-nums ${amount.className}`}>
                    {amount.text}
                  </span>
                  <TransactionRowActions transaction={t} />
                </li>
              );
            })}
          </ul>
        </CardContent>
      </Card>
      <div className="flex justify-between">
        {cursor ? (
          <Link
            href={buildMovimientosHref(filters)}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Volver a los más recientes
          </Link>
        ) : (
          <span />
        )}
        {nextCursor ? (
          <Link
            href={buildMovimientosHref(filters, nextCursor)}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Ver más antiguos
          </Link>
        ) : null}
      </div>
    </div>
  );
}
