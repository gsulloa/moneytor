import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { formatSignedMoney } from "@/lib/money";
import { cn } from "@/lib/utils";

export function PeriodBalance({
  currency,
  incomeMinor,
  expenseMinor,
}: {
  currency: string;
  incomeMinor: bigint;
  expenseMinor: bigint;
}) {
  const net = incomeMinor - expenseMinor;
  const zero = BigInt(0);
  return (
    <section aria-labelledby="period-balance-title">
      <p id="period-balance-title" className="text-sm text-muted-foreground">
        Balance del periodo · {currency}
      </p>
      <p
        className={cn(
          "text-[28px] font-semibold leading-tight tabular-nums sm:text-[32px]",
          net > zero ? "text-income" : net < zero ? "text-expense" : "text-foreground",
        )}
      >
        {formatSignedMoney(net, currency)}
      </p>
      <dl className="mt-2 grid grid-cols-2 gap-3 text-sm">
        <div>
          <dt className="flex items-center gap-1 text-muted-foreground">
            <ArrowUpRight className="size-4 text-income" aria-hidden="true" />
            Ingresos
          </dt>
          <dd className="font-semibold tabular-nums text-income">
            {formatSignedMoney(incomeMinor, currency)}
          </dd>
        </div>
        <div>
          <dt className="flex items-center gap-1 text-muted-foreground">
            <ArrowDownRight className="size-4 text-expense" aria-hidden="true" />
            Gastos
          </dt>
          <dd className="font-semibold tabular-nums text-expense">
            {formatSignedMoney(-expenseMinor, currency)}
          </dd>
        </div>
      </dl>
    </section>
  );
}
