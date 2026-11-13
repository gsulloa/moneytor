import { CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";
import { CategoryIcon } from "@/components/categories/category-icon";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import {
  BUDGET_PERIOD_LABELS,
  budgetPercent,
  budgetStatus,
  formatPeriodLabel,
  isBudgetApproximate,
  type BudgetListItem,
} from "@/lib/budgets";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { BudgetFxNote } from "./budget-fx-note";
import { BudgetRowActions } from "./budget-row-actions";

export const BUDGET_STATUS_UI = {
  ok: {
    Icon: CircleCheck,
    text: "text-emerald-700 dark:text-emerald-400",
    bar: "[&_[data-slot=progress-indicator]]:bg-emerald-600",
  },
  warning: {
    Icon: TriangleAlert,
    text: "text-amber-700 dark:text-amber-400",
    bar: "[&_[data-slot=progress-indicator]]:bg-amber-500",
  },
  exceeded: {
    Icon: CircleAlert,
    text: "text-destructive",
    bar: "[&_[data-slot=progress-indicator]]:bg-destructive",
  },
} as const;

export function BudgetCard({ budget }: { budget: BudgetListItem }) {
  const { spentMinor: spent, amountMinor: amount, currency } = budget;
  const status = budgetStatus(spent, amount);
  const percent = budgetPercent(spent, amount);
  const remaining = amount - spent;
  const fmt = (m: number) => formatMoney(m, currency);
  const ui = BUDGET_STATUS_UI[status];
  const pre = isBudgetApproximate(budget) ? "≈ " : "";

  let statusText: string;
  if (status === "ok") statusText = `En curso · te quedan ${pre}${fmt(remaining)}`;
  else if (status === "warning")
    statusText = `Aviso: llevas el ${percent} % · te quedan ${pre}${fmt(remaining)}`;
  else if (spent === amount) statusText = "Excedido: alcanzaste el límite";
  else statusText = `Excedido por ${pre}${fmt(spent - amount)}`;

  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-3">
            <CategoryIcon icon={budget.categoryIcon} color={budget.categoryColor} />
            <div className="flex flex-col gap-1">
              <span className="font-medium">{budget.categoryName}</span>
              <div className="flex flex-wrap gap-1.5">
                <Badge variant="secondary">{BUDGET_PERIOD_LABELS[budget.period]}</Badge>
                <Badge variant="outline">{currency}</Badge>
                {budget.categoryArchived ? (
                  <Badge variant="outline">Categoría archivada</Badge>
                ) : null}
              </div>
            </div>
          </div>
          <BudgetRowActions budget={budget} />
        </div>
        <p className="text-xs text-muted-foreground">
          {formatPeriodLabel({ start: budget.periodStart, end: budget.periodEnd }, budget.period)}
        </p>
        <Progress
          value={Math.min(percent, 100)}
          aria-label={`Progreso del presupuesto de ${budget.categoryName}: ${percent} % usado`}
          className={cn("[&_[data-slot=progress-track]]:h-2", ui.bar)}
        />
        <div className="flex items-baseline justify-between gap-2 text-sm">
          <span className="tabular-nums">
            <span className="font-semibold">
              {pre}
              {fmt(spent)}
            </span>{" "}
            de {fmt(amount)}
          </span>
          <span className="tabular-nums text-muted-foreground">{percent} %</span>
        </div>
        <BudgetFxNote budget={budget} />
        <div className={cn("flex items-center gap-1.5 text-sm font-medium", ui.text)}>
          <ui.Icon aria-hidden="true" className="size-4" />
          <span>{statusText}</span>
        </div>
      </CardContent>
    </Card>
  );
}
