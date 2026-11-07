import { Plus } from "lucide-react";
import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  formatShortDate,
  parseBudgetSearchParams,
  type BudgetCategoryOption,
} from "@/lib/budgets";
import { DEFAULT_CURRENCY, isCurrencyCode } from "@/lib/money";
import { APP_TIME_ZONE, todayInTimeZone } from "@/lib/periods";
import { requireUser } from "@/server/auth";
import { listBudgetsWithProgress } from "@/server/budgets";
import { listCategories } from "@/server/categories";
import { BudgetCard } from "./budget-card";
import { BudgetFormDialog } from "./budget-form-dialog";
import { PeriodPicker } from "./period-picker";

export async function BudgetsSection({
  searchParams,
}: Pick<PageProps<"/presupuestos">, "searchParams">) {
  const userId = await requireUser();
  const today = todayInTimeZone();
  const { fecha } = parseBudgetSearchParams(await searchParams);
  const referenceDate = fecha ?? today;
  const isToday = referenceDate === today;

  const [categoryRows, budgets] = await Promise.all([
    listCategories(userId),
    listBudgetsWithProgress(userId, referenceDate),
  ]);
  const categoryOptions: BudgetCategoryOption[] = categoryRows
    .filter((c) => c.kind === "expense" && c.archivedAt === null)
    .map(({ id, name, color, icon }) => ({ id, name, color, icon }));
  const defaultCurrency = budgets.map((b) => b.currency).find(isCurrencyCode) ?? DEFAULT_CURRENCY;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <PeriodPicker
          action="/presupuestos"
          label="Ver periodo de la fecha"
          inputId="budget-fecha"
          referenceDate={referenceDate}
          isToday={isToday}
        />
        {categoryOptions.length > 0 ? (
          <BudgetFormDialog
            categories={categoryOptions}
            defaultCurrency={defaultCurrency}
            referenceDate={referenceDate}
            trigger={
              <Button>
                <Plus aria-hidden="true" /> Nuevo presupuesto
              </Button>
            }
          />
        ) : null}
      </div>

      {categoryOptions.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-start gap-3 text-sm text-muted-foreground">
            Para crear presupuestos necesitas al menos una categoría de gasto activa.
            <Link
              href="/categorias"
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              Ir a Categorías
            </Link>
          </CardContent>
        </Card>
      ) : null}

      {!isToday ? (
        <p className="text-sm text-muted-foreground">
          Mostrando los periodos que incluyen el {formatShortDate(referenceDate)}. Los
          presupuestos que crees aquí cuentan desde este periodo.
        </p>
      ) : null}

      {budgets.length === 0 ? (
        <Card>
          <CardContent className="text-sm text-muted-foreground">
            {isToday
              ? "Aún no tienes presupuestos. Crea el primero con «Nuevo presupuesto»."
              : "No hay presupuestos para este periodo."}
          </CardContent>
        </Card>
      ) : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {budgets.map((b) => (
            <li key={b.id}>
              <BudgetCard budget={b} />
            </li>
          ))}
        </ul>
      )}

      <p className="text-xs text-muted-foreground">
        Solo cuentan los gastos de cuentas en la moneda de cada presupuesto; las transferencias no
        cuentan. Las semanas van de lunes a domingo y los meses del 1 al último día (zona horaria{" "}
        {APP_TIME_ZONE}).
      </p>
    </div>
  );
}
