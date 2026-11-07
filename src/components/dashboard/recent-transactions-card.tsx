import Link from "next/link";
import { TransactionRowSummary } from "@/components/transactions/transaction-row-summary";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { TransactionListItem } from "@/lib/transactions";

export function RecentTransactionsCard({ items }: { items: TransactionListItem[] }) {
  return (
    <Card className="rounded-2xl">
      <CardHeader>
        <CardTitle>Últimos movimientos</CardTitle>
        <CardAction>
          <Link href="/movimientos" className={buttonVariants({ variant: "ghost", size: "sm" })}>
            Ver todos
          </Link>
        </CardAction>
      </CardHeader>
      <CardContent>
        {items.length === 0 ? (
          <div className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
            <p>Aún no tienes movimientos.</p>
            <Link href="/movimientos" className={buttonVariants({ variant: "outline", size: "sm" })}>
              Registrar un movimiento
            </Link>
          </div>
        ) : (
          <ul className="divide-y">
            {items.map((t) => (
              <li key={t.id} className="flex items-center gap-3 py-2">
                <TransactionRowSummary transaction={t} />
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
