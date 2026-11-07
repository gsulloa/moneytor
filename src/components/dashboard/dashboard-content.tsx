import { PeriodPicker } from "@/components/budgets/period-picker";
import { formatPeriodLabel, parseBudgetSearchParams } from "@/lib/budgets";
import { todayInTimeZone } from "@/lib/periods";
import { requireUser } from "@/server/auth";
import { getDashboardData } from "@/server/dashboard";
import { BalancesCard } from "./balances-card";
import { BudgetsSummaryCard } from "./budgets-summary-card";
import { DashboardOnboarding } from "./dashboard-onboarding";
import { ExpensesByCategoryCard } from "./expenses-by-category-card";
import { PeriodSummaryCard } from "./period-summary-card";
import { RecentTransactionsCard } from "./recent-transactions-card";

export async function DashboardContent({
  searchParams,
}: Pick<PageProps<"/dashboard">, "searchParams">) {
  const userId = await requireUser(); // primero: hace await connection()
  const today = todayInTimeZone(); // después de requireUser (cacheComponents)
  const { fecha } = parseBudgetSearchParams(await searchParams);
  const referenceDate = fecha ?? today;
  const isToday = referenceDate === today;
  const data = await getDashboardData(userId, referenceDate);

  if (!data.hasAnyAccount) return <DashboardOnboarding />;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <h2 className="text-lg font-semibold first-letter:uppercase">
          {formatPeriodLabel(data.range, "monthly")}
        </h2>
        <PeriodPicker
          action="/dashboard"
          label="Ver mes de la fecha"
          inputId="dashboard-fecha"
          referenceDate={referenceDate}
          isToday={isToday}
        />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <BalancesCard balances={data.balances} />
        <PeriodSummaryCard summary={data.summary} range={data.range} />
        <ExpensesByCategoryCard summary={data.summary} />
        <BudgetsSummaryCard
          budgets={data.budgets}
          referenceDate={referenceDate}
          isToday={isToday}
        />
      </div>
      <RecentTransactionsCard items={data.recent} />
    </div>
  );
}
