import Link from "next/link";
import { BUDGET_STATUS_UI } from "@/components/budgets/budget-card";
import { BudgetFxNote } from "@/components/budgets/budget-fx-note";
import { CategoryIcon } from "@/components/categories/category-icon";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import {
  BUDGET_PERIOD_LABELS,
  budgetPercent,
  budgetStatus,
  isBudgetApproximate,
  type BudgetListItem,
  type BudgetStatus,
} from "@/lib/budgets";
import { DASHBOARD_BUDGETS_LIMIT } from "@/lib/dashboard";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";

export function BudgetsSummaryCard({
  budgets,
  referenceDate,
  isToday,
}: {
  budgets: BudgetListItem[];
  referenceDate: string;
  isToday: boolean;
}) {
  const href = isToday ? "/presupuestos" : `/presupuestos?fecha=${referenceDate}`;
  const items = budgets.map((b) => ({
    b,
    status: budgetStatus(b.spentMinor, b.amountMinor),
    percent: budgetPercent(b.spentMinor, b.amountMinor),
  }));
  const counts: Record<BudgetStatus, number> = { ok: 0, warning: 0, exceeded: 0 };
  for (const i of items) counts[i.status] += 1;
  items.sort(
    (x, y) => y.percent - x.percent || x.b.categoryName.localeCompare(y.b.categoryName, "es"),
  );
  const shown = items.slice(0, DASHBOARD_BUDGETS_LIMIT);
  const hidden = items.length - shown.length;
  const countParts = [
    counts.ok > 0 ? `${counts.ok} en curso` : null,
    counts.warning > 0 ? `${counts.warning} en aviso` : null,
    counts.exceeded > 0 ? `${counts.exceeded} excedidos` : null,
  ].filter((p): p is string => p !== null);

  return (
    <Card className="rounded-2xl">
      <CardHeader>
        <CardTitle>Presupuestos</CardTitle>
        <CardAction>
          <Link href={href} className={buttonVariants({ variant: "ghost", size: "sm" })}>
            Ver presupuestos
          </Link>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {items.length === 0 ? (
          <div className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
            <p>Aún no tienes presupuestos para este periodo.</p>
            <Link href={href} className={buttonVariants({ variant: "outline", size: "sm" })}>
              Ir a Presupuestos
            </Link>
          </div>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">{countParts.join(" · ")}</p>
            <ul className="flex flex-col gap-3">
              {shown.map(({ b, status, percent }) => {
                const ui = BUDGET_STATUS_UI[status];
                const periodLabel = BUDGET_PERIOD_LABELS[b.period];
                return (
                  <li key={b.id} className="flex flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <CategoryIcon
                        icon={b.categoryIcon}
                        color={b.categoryColor}
                        className="size-7"
                      />
                      <span className="font-medium">{b.categoryName}</span>
                      <Badge variant="secondary">{periodLabel}</Badge>
                      <Badge variant="outline">{b.currency}</Badge>
                    </div>
                    <Progress
                      value={Math.min(percent, 100)}
                      aria-label={`Progreso del presupuesto de ${b.categoryName} (${periodLabel}, ${b.currency}): ${percent} % usado`}
                      className={cn("[&_[data-slot=progress-track]]:h-1.5", ui.bar)}
                    />
                    <div className="flex items-center justify-between gap-2 text-sm">
                      <span className="tabular-nums">
                        <span className="font-semibold">
                          {isBudgetApproximate(b) ? "≈ " : ""}
                          {formatMoney(b.spentMinor, b.currency)}
                        </span>{" "}
                        de {formatMoney(b.amountMinor, b.currency)}
                      </span>
                      <span className={cn("flex items-center gap-1 tabular-nums", ui.text)}>
                        <ui.Icon aria-hidden="true" className="size-4" />
                        {percent} %
                      </span>
                    </div>
                    <BudgetFxNote budget={b} />
                  </li>
                );
              })}
            </ul>
            {hidden > 0 ? <p className="text-xs text-muted-foreground">y {hidden} más</p> : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
