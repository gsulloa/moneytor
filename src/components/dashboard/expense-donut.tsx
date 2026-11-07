import { CATEGORY_OTHER_COLOR_VAR, categoryColorVar } from "@/lib/categories";
import type { DonutSegment } from "@/lib/dashboard";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";

const R = 52;
const STROKE = 10;
const C = 2 * Math.PI * R;
const GAP = 1.2; // ≈ 2 px al tamaño mostrado: deja ver la tarjeta entre segmentos

/**
 * Dona SVG propia. Decorativa (`aria-hidden`): la fuente de verdad para lectores de pantalla
 * es la lista de gasto por categoría. Los floats son solo geometría, no dinero.
 */
export function ExpenseDonut({
  segments,
  currency,
  totalMinor,
}: {
  segments: DonutSegment[];
  currency: string;
  totalMinor: bigint;
}) {
  const total = Number(totalMinor);
  const totalText = formatMoney(totalMinor, currency);
  const arcs = segments.map((seg, i) => {
    const len = total > 0 ? (seg.amountMinor / total) * C : 0;
    const before = segments
      .slice(0, i)
      .reduce((acc, s) => acc + (total > 0 ? (s.amountMinor / total) * C : 0), 0);
    return {
      seg,
      offset: before,
      dash: segments.length > 1 ? Math.max(len - GAP, 0.5) : len,
    };
  });

  return (
    <div className="relative aspect-square w-full">
      <svg viewBox="0 0 120 120" aria-hidden="true" className="size-full">
        <circle cx="60" cy="60" r={R} fill="none" stroke="var(--muted)" strokeWidth={STROKE} />
        <g
          className="origin-center motion-safe:animate-[donut-in_250ms_ease-out]"
          style={{ transformBox: "fill-box" }}
        >
          <g transform="rotate(-90 60 60)">
            {arcs.map((a) => (
              <circle
                key={a.seg.key}
                cx="60"
                cy="60"
                r={R}
                fill="none"
                stroke={a.seg.isOther ? CATEGORY_OTHER_COLOR_VAR : categoryColorVar(a.seg.color)}
                strokeWidth={STROKE}
                strokeDasharray={`${a.dash} ${C - a.dash}`}
                strokeDashoffset={-a.offset}
              />
            ))}
          </g>
        </g>
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
        {segments.length === 0 ? (
          <p className="max-w-[8rem] text-xs text-muted-foreground">Sin gastos en este periodo</p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">Gastos</p>
            <p
              className={cn(
                "font-semibold tabular-nums",
                totalText.length > 9 ? "text-sm md:text-base" : "text-lg md:text-xl",
              )}
            >
              {totalText}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
