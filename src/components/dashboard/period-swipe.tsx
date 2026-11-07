"use client";

import { useRouter } from "next/navigation";
import { useRef } from "react";
import { cn } from "@/lib/utils";

const MIN_DISTANCE = 48;
const MAX_DURATION_MS = 700;

type Start = { x: number; y: number; t: number; id: number };

/**
 * Swipe horizontal = flechas de periodo (mejora progresiva: las flechas siempre están).
 * Sin estado ni animación propia.
 */
export function PeriodSwipe({
  prevHref,
  nextHref,
  className,
  children,
}: {
  prevHref: string;
  nextHref: string;
  className?: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const start = useRef<Start | null>(null);

  return (
    <div
      className={cn("touch-pan-y", className)}
      onPointerDown={(e) => {
        if (e.pointerType === "mouse") return;
        start.current = { x: e.clientX, y: e.clientY, t: e.timeStamp, id: e.pointerId };
      }}
      onPointerUp={(e) => {
        const s = start.current;
        start.current = null;
        if (!s || s.id !== e.pointerId) return;
        const dx = e.clientX - s.x;
        const dy = e.clientY - s.y;
        const dt = e.timeStamp - s.t;
        if (Math.abs(dx) >= MIN_DISTANCE && Math.abs(dx) > 1.5 * Math.abs(dy) && dt <= MAX_DURATION_MS) {
          router.push(dx < 0 ? nextHref : prevHref, { scroll: false });
        }
      }}
      onPointerCancel={() => {
        start.current = null;
      }}
    >
      {children}
    </div>
  );
}
