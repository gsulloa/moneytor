import { CATEGORY_OTHER_COLOR_VAR, categoryColorVar } from "@/lib/categories";
import type { DonutSegment } from "@/lib/dashboard";
import { formatMoney } from "@/lib/money";
import { ExpenseDonutChart, type DonutArc } from "./expense-donut-chart";

const R = 52;
const STROKE = 10;
const C = 2 * Math.PI * R;
const GAP = 1.2; // ≈ 2 px al tamaño mostrado: deja ver la tarjeta entre segmentos

/**
 * Dona SVG propia. La geometría y los textos se calculan en server; la interacción
 * (hover/toque/foco) vive en `ExpenseDonutChart`. Los floats son solo geometría, no dinero.
 */
export function ExpenseDonut({
  segments,
  currency,
  totalMinor,
  approximate,
}: {
  segments: DonutSegment[];
  currency: string;
  totalMinor: bigint;
  approximate: boolean;
}) {
  const total = Number(totalMinor);
  const arcs: DonutArc[] = segments.map((seg, i) => {
    const len = total > 0 ? (seg.amountMinor / total) * C : 0;
    const before = segments
      .slice(0, i)
      .reduce((acc, s) => acc + (total > 0 ? (s.amountMinor / total) * C : 0), 0);
    return {
      key: seg.key,
      name: seg.name,
      stroke: seg.isOther ? CATEGORY_OTHER_COLOR_VAR : categoryColorVar(seg.color),
      offset: before,
      dash: segments.length > 1 ? Math.max(len - GAP, 0.5) : len,
      amountText: `${seg.approximate ? "≈ " : ""}${formatMoney(seg.amountMinor, currency)}`,
      percent: seg.percent,
    };
  });

  return (
    <ExpenseDonutChart
      arcs={arcs}
      totalText={`${approximate ? "≈ " : ""}${formatMoney(totalMinor, currency)}`}
      circumference={C}
      radius={R}
      stroke={STROKE}
    />
  );
}
