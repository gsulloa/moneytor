import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { formatPeriodLabel } from "@/lib/budgets";
import type { CurrencySummary } from "@/lib/dashboard";
import { formatMoney } from "@/lib/money";
import type { PeriodRange } from "@/lib/periods";
import { buildMovimientosHref } from "@/lib/transactions";
import { cn } from "@/lib/utils";

export function PeriodSummaryCard({
  summary,
  range,
}: {
  summary: CurrencySummary[];
  range: PeriodRange;
}) {
  const label = formatPeriodLabel(range, "monthly");
  const zero = BigInt(0);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Ingresos y gastos</CardTitle>
        <CardDescription className="first-letter:uppercase">{label}</CardDescription>
        <CardAction>
          <Link
            href={buildMovimientosHref({ from: range.start, to: range.end })}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            Ver movimientos
          </Link>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {summary.length === 0 ? (
          <div className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
            <p>No hay ingresos ni gastos en {label}.</p>
            <Link href="/movimientos" className={buttonVariants({ variant: "outline", size: "sm" })}>
              Ir a Movimientos
            </Link>
          </div>
        ) : (
          summary.map((s) => (
            <section key={s.currency} className="flex flex-col gap-2">
              <Badge variant="outline" className="self-start">
                {s.currency}
              </Badge>
              <dl className="grid grid-cols-3 gap-2 text-sm">
                <div>
                  <dt className="text-xs text-muted-foreground">Ingresos</dt>
                  <dd className="font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                    {formatMoney(s.incomeMinor, s.currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Gastos</dt>
                  <dd className="font-semibold tabular-nums">
                    {formatMoney(s.expenseMinor, s.currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Neto</dt>
                  <dd
                    className={cn(
                      "font-semibold tabular-nums",
                      s.netMinor < zero && "text-destructive",
                    )}
                  >
                    {s.netMinor > zero ? "+" : ""}
                    {formatMoney(s.netMinor, s.currency)}
                  </dd>
                </div>
              </dl>
            </section>
          ))
        )}
        <p className="text-xs text-muted-foreground">
          Las transferencias entre tus cuentas no cuentan como ingreso ni gasto.
        </p>
      </CardContent>
    </Card>
  );
}
