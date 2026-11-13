import Link from "next/link";
import { TransactionRowActions } from "@/components/transactions/transaction-row-actions";
import { TransactionRowSummary } from "@/components/transactions/transaction-row-summary";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  buildMovimientosHref,
  hasActiveFilters,
  type TransactionCursor,
  type TransactionFilters,
  type TransactionListItem,
} from "@/lib/transactions";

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
            {items.map((t) => (
              <li key={t.id} id={`tx-${t.id}`} className="flex scroll-mt-20 items-center gap-3 py-2">
                <TransactionRowSummary transaction={t} />
                <TransactionRowActions transaction={t} />
              </li>
            ))}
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
