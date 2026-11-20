import { formatFxUsed, formatUnconvertedCount, type FxUsed } from "@/lib/fx-rates";
import { cn } from "@/lib/utils";

export function BudgetFxNote({
  budget,
  className,
  missingText,
}: {
  budget: { fxUsed: FxUsed[]; unconvertedCount: number };
  className?: string;
  missingText?: string | null;
}) {
  const lines = budget.fxUsed.map(formatFxUsed);
  const missing =
    missingText !== undefined ? missingText : formatUnconvertedCount(budget.unconvertedCount);
  if (lines.length === 0 && !missing) return null;
  return (
    <div className={cn("flex flex-col gap-0.5 text-xs text-muted-foreground", className)}>
      {lines.map((line) => (
        <p key={line} className="tabular-nums">
          {line}
        </p>
      ))}
      {missing ? <p className="text-amber-700 dark:text-amber-400">{missing}</p> : null}
    </div>
  );
}
