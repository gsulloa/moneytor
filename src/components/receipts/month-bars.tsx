import { formatMoney } from "@/lib/money";
import { formatMonthLabel } from "@/lib/receipts";

export type MonthBar = {
  month: string; // "YYYY-MM"
  valueMinor: number;
  maxMinor: number; // máximo de la serie (viene de SQL), solo para escalar la barra
  detail: string | null;
};

export function MonthBars({
  bars,
  currency,
  label,
}: {
  bars: MonthBar[];
  currency: string;
  label: string;
}) {
  return (
    <ul aria-label={label} className="flex flex-col gap-2">
      {bars.map((b) => {
        // Los floats son solo geometría del SVG; nunca se muestran como montos.
        const width = b.maxMinor > 0 ? (b.valueMinor / b.maxMinor) * 100 : 0;
        return (
          <li key={b.month} className="flex flex-col gap-0.5">
            <div className="grid grid-cols-[4.5rem_1fr_auto] items-center gap-3 text-sm">
              <span className="text-muted-foreground">{formatMonthLabel(b.month)}</span>
              <svg
                viewBox="0 0 100 8"
                preserveAspectRatio="none"
                aria-hidden="true"
                className="h-2 w-full"
              >
                <rect x="0" y="0" width="100" height="8" rx="1" fill="var(--muted)" />
                <rect x="0" y="0" width={width} height="8" rx="1" fill="var(--primary)" />
              </svg>
              <span className="tabular-nums">{formatMoney(b.valueMinor, currency)}</span>
            </div>
            <p className="pl-[5.25rem] text-xs text-muted-foreground">
              {b.valueMinor === 0 ? "Sin compras" : b.detail}
            </p>
          </li>
        );
      })}
    </ul>
  );
}
