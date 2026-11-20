import { TrendingUp } from "lucide-react";
import type { AccountValuationSummary } from "@/lib/accounts";
import { rentabilityText } from "@/lib/valuations";

export function RentabilityLine({
  valuation,
  currency,
  year,
}: {
  valuation: AccountValuationSummary;
  currency: string;
  year: string;
}) {
  return (
    <p className="flex items-center gap-1 text-xs text-muted-foreground">
      <TrendingUp aria-hidden="true" className="size-3" />
      {rentabilityText(valuation, currency, year)}
    </p>
  );
}
