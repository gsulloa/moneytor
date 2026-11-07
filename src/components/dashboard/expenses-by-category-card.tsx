import { CategoryIcon } from "@/components/categories/category-icon";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { categoryColorVar } from "@/lib/categories";
import type { CurrencySummary } from "@/lib/dashboard";
import { formatMoney } from "@/lib/money";

export function ExpensesByCategoryCard({ summary }: { summary: CurrencySummary[] }) {
  const withExpenses = summary.filter((s) => s.expenseMinor > BigInt(0));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Gasto por categoría</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {withExpenses.length === 0 ? (
          <p className="text-sm text-muted-foreground">Sin gastos registrados en este mes.</p>
        ) : (
          withExpenses.map((s) => (
            <section key={s.currency} className="flex flex-col gap-3">
              <Badge variant="outline" className="self-start">
                {s.currency}
              </Badge>
              <ul className="flex flex-col gap-3">
                {s.topExpenses.map((e) => (
                  <li key={e.categoryId ?? "none"} className="flex flex-col gap-1.5">
                    <div className="flex items-center gap-2 text-sm">
                      <CategoryIcon icon={e.icon} color={e.color} className="size-7" />
                      <span className="min-w-0 flex-1 truncate font-medium">{e.name}</span>
                      <span className="whitespace-nowrap tabular-nums">
                        {formatMoney(e.amountMinor, s.currency)}
                      </span>
                      <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">
                        {e.percent} %
                      </span>
                    </div>
                    <div
                      className="h-2 w-full overflow-hidden rounded-full bg-muted"
                      aria-hidden="true"
                    >
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${e.percent}%`,
                          backgroundColor: categoryColorVar(e.color),
                        }}
                      />
                    </div>
                  </li>
                ))}
                {s.otherExpenses ? (
                  <li className="flex flex-col gap-1.5">
                    <div className="flex items-center gap-2 text-sm">
                      <span className="min-w-0 flex-1 truncate font-medium">
                        Otras categorías ({s.otherExpenses.count})
                      </span>
                      <span className="whitespace-nowrap tabular-nums">
                        {formatMoney(s.otherExpenses.amountMinor, s.currency)}
                      </span>
                      <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">
                        {s.otherExpenses.percent} %
                      </span>
                    </div>
                    <div
                      className="h-2 w-full overflow-hidden rounded-full bg-muted"
                      aria-hidden="true"
                    >
                      <div
                        className="h-full rounded-full bg-muted-foreground/40"
                        style={{ width: `${s.otherExpenses.percent}%` }}
                      />
                    </div>
                  </li>
                ) : null}
              </ul>
            </section>
          ))
        )}
      </CardContent>
    </Card>
  );
}
