import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ReconciliationLine } from "@/components/accounts/reconciliation-line";
import { ACCOUNT_TYPE_LABELS } from "@/lib/accounts";
import type { CurrencyBalances } from "@/lib/dashboard";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";

export function BalancesCard({ balances }: { balances: CurrencyBalances[] }) {
  return (
    <Card className="rounded-2xl">
      <CardHeader>
        <CardTitle>Saldos</CardTitle>
        <CardAction>
          <Link href="/cuentas" className={buttonVariants({ variant: "ghost", size: "sm" })}>
            Ver cuentas
          </Link>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {balances.length === 0 ? (
          <div className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
            <p>No tienes cuentas activas.</p>
            <Link href="/cuentas" className={buttonVariants({ variant: "outline", size: "sm" })}>
              Ir a Cuentas
            </Link>
          </div>
        ) : (
          balances.map((group) => (
            <section key={group.currency} aria-labelledby={`balances-${group.currency}`}>
              <div className="flex items-center justify-between gap-2">
                <Badge id={`balances-${group.currency}`} variant="outline">
                  {group.currency}
                </Badge>
                <p className="text-sm">
                  <span className="text-muted-foreground">Total </span>
                  <span
                    className={cn(
                      "font-semibold tabular-nums",
                      group.totalMinor < BigInt(0) && "text-destructive",
                    )}
                  >
                    {formatMoney(group.totalMinor, group.currency)}
                  </span>
                </p>
              </div>
              <ul className="mt-2 divide-y">
                {group.accounts.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 py-2">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{a.name}</p>
                      <p className="text-xs text-muted-foreground">{ACCOUNT_TYPE_LABELS[a.type]}</p>
                    </div>
                    <span
                      className={cn(
                        "whitespace-nowrap tabular-nums",
                        a.balanceMinor < 0 && "text-destructive",
                      )}
                    >
                      {formatMoney(a.balanceMinor, group.currency)}
                    </span>
                    {a.reconciliation && (
                      <div className="w-full">
                        <ReconciliationLine
                          compact
                          reconciliation={a.reconciliation}
                          currency={group.currency}
                        />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
        <p className="text-xs text-muted-foreground">Totales por moneda, sin conversión.</p>
      </CardContent>
    </Card>
  );
}
