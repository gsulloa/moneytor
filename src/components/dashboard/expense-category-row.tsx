"use client";

import { useCategoryHighlight } from "@/components/dashboard/category-highlight";

/** Fila de la lista que se resalta junto con su segmento de la dona. */
export function HighlightableRow({
  segmentKey,
  children,
}: {
  segmentKey: string;
  children: React.ReactNode;
}) {
  const { active, setActive } = useCategoryHighlight();
  const clear = () => setActive((cur) => (cur === segmentKey ? null : cur));
  return (
    <li
      data-active={active === segmentKey ? "true" : undefined}
      className="rounded-xl transition-colors duration-150 motion-reduce:transition-none data-[active=true]:bg-muted"
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") setActive(segmentKey);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse") clear();
      }}
      onFocus={() => setActive(segmentKey)}
      onBlur={clear}
    >
      {children}
    </li>
  );
}
