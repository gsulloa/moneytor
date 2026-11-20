import {
  PERIOD_KIND_LABELS,
  dashboardHref,
  formatDashboardPeriodLabel,
  isCurrentPeriod,
  parseDashboardSearchParams,
  shiftedPeriod,
  switchKind,
  todayPeriod,
  type DashboardPeriod,
} from "@/lib/dashboard-period";
import { cookies } from "next/headers";
import {
  DASHBOARD_CURRENCY_COOKIE,
  buildDonutSegments,
  orderRingCategories,
  parseCurrencyCookie,
  pickDashboardCurrency,
} from "@/lib/dashboard";
import { summarizeCategorySpend, summarizePeriodTotals } from "@/lib/dashboard-fx";
import { DEFAULT_CURRENCY, isCurrencyCode, type CurrencyCode } from "@/lib/money";
import { PERIOD_KINDS, todayInTimeZone } from "@/lib/periods";
import type { QuickEntryAccount } from "@/lib/quick-entry";
import { QuickEntrySheet } from "@/components/quick-entry/quick-entry-sheet";
import { requireUser } from "@/server/auth";
import { listSuggestionHistory } from "@/server/category-suggestions";
import { getDashboardData } from "@/server/dashboard";
import { BalancesCard } from "./balances-card";
import { CategoryHighlightProvider } from "./category-highlight";
import { BudgetsSummaryCard } from "./budgets-summary-card";
import { DashboardHero } from "./dashboard-hero";
import { DashboardOnboarding } from "./dashboard-onboarding";
import { ExpenseCategoryList } from "./expense-category-list";
import { PendingCategorizationBanner } from "./pending-categorization-banner";
import { ReviewsPendingBanner } from "./reviews-pending-banner";
import { RecentTransactionsCard } from "./recent-transactions-card";

export async function DashboardContent({
  searchParams,
}: Pick<PageProps<"/dashboard">, "searchParams">) {
  const userId = await requireUser(); // primero: hace await connection()
  const today = todayInTimeZone(); // después de requireUser (cacheComponents)
  const remembered = parseCurrencyCookie((await cookies()).get(DASHBOARD_CURRENCY_COOKIE)?.value);
  const params = parseDashboardSearchParams(await searchParams, today);
  const period: DashboardPeriod = {
    kind: params.kind,
    range: params.range,
    referenceDate: params.referenceDate,
  };
  const [data, suggestionHistory] = await Promise.all([
    getDashboardData(userId, params.range, params.referenceDate),
    listSuggestionHistory(userId),
  ]);

  if (!data.hasAnyAccount) return <DashboardOnboarding />;

  const activeCurrencies = data.balances.map((b) => b.currency);
  const firstActive = data.accounts.find((a) => !a.archived)?.currency ?? DEFAULT_CURRENCY;
  const currency = pickDashboardCurrency({
    requested: params.currency,
    remembered,
    activeCurrencies,
    firstActiveCurrency: firstActive,
    summary: data.summary,
  });
  const view = summarizeCategorySpend(currency, data.categorySpend, data.fxTable);
  const totals = summarizePeriodTotals(currency, data.categorySpend, data.fxTable);
  const segments = buildDonutSegments(view);
  const approximate = view.fxUsed.length > 0;
  const keep = params.currency; // se preserva solo una moneda pedida explícitamente
  const quickAccounts: QuickEntryAccount[] = data.accounts
    .filter((a) => !a.archived && isCurrencyCode(a.currency))
    .map((a) => ({ id: a.id, name: a.name, currency: a.currency as CurrencyCode }));
  const canRegister = quickAccounts.length > 0;
  const label = formatDashboardPeriodLabel(period);

  return (
    <div className="flex flex-col gap-4 lg:gap-6">
      {canRegister ? (
        <QuickEntrySheet
          accounts={quickAccounts}
          categories={data.categories}
          preferredCurrency={currency}
          today={today}
          suggestionHistory={suggestionHistory}
        />
      ) : null}
      {data.reviewCount > 0 ? <ReviewsPendingBanner count={data.reviewCount} /> : null}
      {data.pendingCount > 0 ? <PendingCategorizationBanner count={data.pendingCount} /> : null}
      <CategoryHighlightProvider>
      <DashboardHero
        nav={{
          label,
          kindLinks: PERIOD_KINDS.map((k) => ({
            kind: k,
            label: PERIOD_KIND_LABELS[k],
            href: dashboardHref({ ...switchKind(period, k), currency: keep }),
            active: k === period.kind,
          })),
          prevHref: dashboardHref({ ...shiftedPeriod(period, -1, today), currency: keep }),
          nextHref: dashboardHref({ ...shiftedPeriod(period, 1, today), currency: keep }),
          todayHref: isCurrentPeriod(period, today)
            ? null
            : dashboardHref({ ...todayPeriod(period.kind, today), currency: keep }),
          rangeForm:
            period.kind === "range"
              ? { start: period.range.start, end: period.range.end, currency: keep }
              : null,
          invalidRange: params.invalidRange,
        }}
        currencyLinks={
          activeCurrencies.length > 1
            ? activeCurrencies.map((c) => ({
                code: c,
                href: dashboardHref({ ...period, currency: c }),
                active: c === currency,
              }))
            : []
        }
        currency={currency}
        incomeMinor={totals.incomeMinor}
        expenseMinor={totals.expenseMinor}
        totalsApproximate={totals.fxUsed.length > 0}
        totalsFx={{ fxUsed: totals.fxUsed, unconvertedCount: totals.unconvertedCount }}
        segments={segments}
        donutTotalMinor={view.expenseMinor}
        approximate={approximate}
        ring={orderRingCategories(data.categories, view.expenses)}
        canRegister={canRegister}
      />
      <div className="grid gap-4 lg:grid-cols-2 lg:gap-6">
        <ExpenseCategoryList
          currency={currency}
          expenses={view.expenses}
          fx={{ fxUsed: view.fxUsed, unconvertedCount: view.unconvertedCount }}
          range={period.range}
          periodLabel={label}
          segments={segments}
        />
        <BudgetsSummaryCard
          budgets={data.budgets}
          referenceDate={period.referenceDate}
          isToday={period.referenceDate === today}
        />
        <BalancesCard balances={data.balances} />
        <RecentTransactionsCard items={data.recent} />
      </div>
      </CategoryHighlightProvider>
    </div>
  );
}
