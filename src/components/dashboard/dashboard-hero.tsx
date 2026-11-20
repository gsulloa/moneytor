import { CategoryRing } from "@/components/dashboard/category-ring";
import { CurrencyChips } from "@/components/dashboard/currency-chips";
import { EntryButtons } from "@/components/dashboard/entry-buttons";
import { ExpenseDonut } from "@/components/dashboard/expense-donut";
import { PeriodBalance } from "@/components/dashboard/period-balance";
import { PeriodNav, type PeriodNavProps } from "@/components/dashboard/period-nav";
import { Card, CardContent } from "@/components/ui/card";
import type { DonutSegment } from "@/lib/dashboard";
import type { FxUsed } from "@/lib/fx-rates";
import type { CategoryOption } from "@/lib/transactions";

export type DashboardHeroProps = {
  nav: PeriodNavProps;
  currencyLinks: { code: string; href: string; active: boolean }[];
  currency: string;
  incomeMinor: bigint;
  expenseMinor: bigint;
  totalsApproximate: boolean;
  totalsFx: { fxUsed: FxUsed[]; unconvertedCount: number };
  segments: DonutSegment[];
  donutTotalMinor: bigint;
  approximate: boolean;
  ring: { items: CategoryOption[]; overflow: boolean };
  canRegister: boolean;
};

export function DashboardHero({
  nav,
  currencyLinks,
  currency,
  incomeMinor,
  expenseMinor,
  totalsApproximate,
  totalsFx,
  segments,
  donutTotalMinor,
  approximate,
  ring,
  canRegister,
}: DashboardHeroProps) {
  return (
    <Card className="rounded-2xl">
      <CardContent className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,440px)] lg:gap-x-8">
        <div className="lg:col-start-1">
          <PeriodNav {...nav} />
        </div>
        <div className="lg:col-start-1 empty:hidden">
          <CurrencyChips links={currencyLinks} />
        </div>
        <div className="lg:col-start-1">
          <PeriodBalance
            currency={currency}
            incomeMinor={incomeMinor}
            expenseMinor={expenseMinor}
            approximate={totalsApproximate}
            fx={totalsFx}
          />
        </div>
        <div className="lg:col-start-2 lg:row-span-4 lg:row-start-1 lg:self-center">
          <CategoryRing
            items={ring.items}
            overflow={ring.overflow}
            canRegister={canRegister}
            prevHref={nav.prevHref}
            nextHref={nav.nextHref}
            donut={
              <ExpenseDonut
                segments={segments}
                currency={currency}
                totalMinor={donutTotalMinor}
                approximate={approximate}
              />
            }
          />
        </div>
        <div className="lg:col-start-1">
          <EntryButtons canRegister={canRegister} />
        </div>
      </CardContent>
    </Card>
  );
}
