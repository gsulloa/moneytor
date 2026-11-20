import Link from "next/link";
import { CategoryIcon } from "@/components/categories/category-icon";
import { BudgetFxNote } from "@/components/budgets/budget-fx-note";
import type { FxUsed } from "@/lib/fx-rates";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { HighlightableRow } from "@/components/dashboard/expense-category-row";
import { categoryColorVar } from "@/lib/categories";
import { donutSegmentKey, type CategoryExpense, type DonutSegment } from "@/lib/dashboard";
import { formatMoney } from "@/lib/money";
import type { PeriodRange } from "@/lib/periods";
import { buildMovimientosHref } from "@/lib/transactions";

const ROW_FOCUS =
  "outline-none focus-visible:ring-[3px] focus-visible:ring-ring";

/** Lista accesible del gasto por categoría: detalle completo; la dona muestra solo el top y "Otras". */
export function ExpenseCategoryList({
  currency,
  expenses,
  range,
  periodLabel,
  fx,
  segments,
}: {
  currency: string;
  expenses: CategoryExpense[];
  fx: { fxUsed: FxUsed[]; unconvertedCount: number };
  range: PeriodRange;
  periodLabel: string;
  segments: DonutSegment[];
}) {
  return (
    <Card className="rounded-2xl">
      <CardHeader>
        <CardTitle id="expense-list-title">Gasto por categoría</CardTitle>
        <CardDescription className="first-letter:uppercase">
          {periodLabel} · {currency}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <BudgetFxNote budget={fx} className="mb-3" />
        {expenses.length === 0 ? (
          <p className="text-sm text-muted-foreground">Sin gastos en este periodo.</p>
        ) : (
          <ul aria-labelledby="expense-list-title" className="flex flex-col gap-1">
            {expenses.map((e) => {
              const body = (
                <>
                  <div className="flex items-center gap-2 text-sm">
                    <CategoryIcon icon={e.icon} color={e.color} className="size-9" />
                    <span className="min-w-0 flex-1 truncate font-medium">{e.name}</span>
                    <span className="whitespace-nowrap tabular-nums">
                      {e.approximate ? "≈ " : ""}
                      {formatMoney(e.amountMinor, currency)}
                    </span>
                    <span className="w-12 text-right text-xs tabular-nums text-muted-foreground">
                      {e.percent} %
                    </span>
                  </div>
                  {e.approximate && e.originals ? (
                    <p className="mt-0.5 truncate pl-11 text-xs tabular-nums text-muted-foreground">
                      de {e.originals.map((o) => formatMoney(o.minor, o.currency)).join(" + ")}
                    </p>
                  ) : null}
                  <div aria-hidden="true" className="mt-1.5 h-1.5 rounded-full bg-muted">
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${e.percent}%`, backgroundColor: categoryColorVar(e.color) }}
                    />
                  </div>
                </>
              );
              const segmentKey = donutSegmentKey(e.categoryId, segments);
              const content = (
                <>
                  {e.categoryId ? (
                    <Link
                      href={buildMovimientosHref({
                        categoryId: e.categoryId,
                        from: range.start,
                        to: range.end,
                      })}
                      className={`block rounded-xl px-2 py-2 hover:bg-muted ${ROW_FOCUS}`}
                    >
                      {body}
                    </Link>
                  ) : (
                    <div className="px-2 py-2">{body}</div>
                  )}
                </>
              );
              return segmentKey !== null ? (
                <HighlightableRow key={e.categoryId ?? "none"} segmentKey={segmentKey}>
                  {content}
                </HighlightableRow>
              ) : (
                <li key={e.categoryId ?? "none"}>{content}</li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
