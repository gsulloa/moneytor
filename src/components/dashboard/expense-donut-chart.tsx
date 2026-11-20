"use client";

import { useEffect, useRef } from "react";
import { useCategoryHighlight } from "@/components/dashboard/category-highlight";
import { cn } from "@/lib/utils";

export type DonutArc = {
  key: string;
  name: string;
  stroke: string; // CSS color var ya resuelta
  dash: number;
  offset: number;
  amountText: string; // formatMoney ya aplicado en server
  percent: number;
};

/** Dona interactiva: hover, toque o foco sobre un segmento muestra su detalle en el centro. */
export function ExpenseDonutChart({
  arcs,
  totalText,
  circumference,
  radius,
  stroke,
}: {
  arcs: DonutArc[];
  totalText: string;
  circumference: number;
  radius: number;
  stroke: number;
}) {
  const { active, setActive } = useCategoryHighlight();
  const rootRef = useRef<HTMLDivElement>(null);
  const activeArc = arcs.find((a) => a.key === active) ?? null;

  useEffect(() => {
    if (active === null) return;
    const onPointerDown = (e: PointerEvent) => {
      const inside =
        e.target instanceof Element &&
        e.target.closest("[data-donut-segment]") !== null &&
        rootRef.current?.contains(e.target);
      if (!inside) setActive(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [active, setActive]);

  return (
    <div ref={rootRef} className="relative aspect-square w-full">
      <svg
        viewBox="0 0 120 120"
        role="group"
        aria-label="Gasto por categoría"
        className="size-full overflow-visible"
      >
        <circle
          cx="60"
          cy="60"
          r={radius}
          fill="none"
          stroke="var(--muted)"
          strokeWidth={stroke}
          aria-hidden="true"
        />
        <g
          className="origin-center motion-safe:animate-[donut-in_250ms_ease-out]"
          style={{ transformBox: "fill-box" }}
        >
          <g transform="rotate(-90 60 60)">
            {arcs.map((a) => (
              <circle
                key={a.key}
                cx="60"
                cy="60"
                r={radius}
                fill="none"
                stroke={a.stroke}
                strokeDasharray={`${a.dash} ${circumference - a.dash}`}
                strokeDashoffset={-a.offset}
                pointerEvents="stroke"
                tabIndex={0}
                role="img"
                aria-label={`${a.name}: ${a.amountText}, ${a.percent} %`}
                data-donut-segment=""
                style={{
                  strokeWidth: active === a.key ? stroke + 3 : stroke,
                  opacity: active !== null && active !== a.key ? 0.35 : 1,
                }}
                className="cursor-pointer outline-none transition-[opacity,stroke-width] duration-150 ease-out motion-reduce:transition-none"
                onPointerEnter={(e) => {
                  if (e.pointerType === "mouse") setActive(a.key);
                }}
                onPointerLeave={(e) => {
                  if (e.pointerType === "mouse") setActive((cur) => (cur === a.key ? null : cur));
                }}
                onClick={() => setActive(a.key)}
                onFocus={() => setActive(a.key)}
                onBlur={() => setActive((cur) => (cur === a.key ? null : cur))}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setActive(null);
                    (e.currentTarget as SVGElement).blur();
                  }
                }}
              />
            ))}
          </g>
        </g>
      </svg>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center"
      >
        {arcs.length === 0 ? (
          <p className="max-w-[8rem] text-xs text-muted-foreground">Sin gastos en este periodo</p>
        ) : activeArc ? (
          <>
            <p className="max-w-[7rem] truncate text-xs text-muted-foreground">{activeArc.name}</p>
            <p
              className={cn(
                "font-semibold tabular-nums",
                activeArc.amountText.length > 9 ? "text-sm md:text-base" : "text-lg md:text-xl",
              )}
            >
              {activeArc.amountText}
            </p>
            <p className="text-xs tabular-nums text-muted-foreground">{activeArc.percent} %</p>
          </>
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
