import Link from "next/link";
import { BUDGET_STATUS_UI } from "@/components/budgets/budget-card";
import { BudgetFxNote } from "@/components/budgets/budget-fx-note";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import {
  budgetPercent,
  budgetStatus,
  formatPeriodLabel,
  isBudgetApproximate,
  type BudgetListItem,
} from "@/lib/budgets";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";

export function FoodBudgetCard({ budget }: { budget: BudgetListItem }) {
  const { spentMinor: spent, amountMinor: amount, currency } = budget;
  const percent = budgetPercent(spent, amount);
  const ui = BUDGET_STATUS_UI[budgetStatus(spent, amount)];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Presupuesto mensual · Comida</CardTitle>
        <CardDescription>
          {formatPeriodLabel({ start: budget.periodStart, end: budget.periodEnd }, "monthly")}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-xs text-muted-foreground">
          Cuenta todo el gasto de la categoría Comida, no solo los tickets.
        </p>
        <Progress
          value={Math.min(percent, 100)}
          aria-label={`Progreso del presupuesto de Comida: ${percent} % usado`}
          className={cn("[&_[data-slot=progress-track]]:h-2", ui.bar)}
        />
        <p className="text-sm tabular-nums">
          {`${isBudgetApproximate(budget) ? "≈ " : ""}${formatMoney(spent, currency)} de ${formatMoney(amount, currency)} · ${percent} %`}
        </p>
        <BudgetFxNote budget={budget} />
        <Link
          href="/presupuestos"
          className={cn(buttonVariants({ variant: "outline", size: "sm" }), "self-start")}
        >
          Ver presupuestos
        </Link>
      </CardContent>
    </Card>
  );
}
