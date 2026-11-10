import { ChevronRight, CircleEllipsis } from "lucide-react";
import Link from "next/link";

export function PendingCategorizationBanner({ count }: { count: number }) {
  return (
    <Link
      href="/movimientos/por-categorizar"
      className="flex min-h-11 items-center gap-3 rounded-2xl border bg-card p-3 text-sm hover:bg-muted"
    >
      <CircleEllipsis className="size-5 shrink-0" aria-hidden="true" />
      <span className="flex-1">
        {count === 1
          ? "Tienes 1 movimiento por categorizar"
          : `Tienes ${count} movimientos por categorizar`}
      </span>
      <span className="flex items-center gap-1 font-medium">
        Categorizar <ChevronRight className="size-4" aria-hidden="true" />
      </span>
    </Link>
  );
}
