import { ChevronRight, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { REVIEWS_PATH } from "@/lib/sync-reviews";

export function ReviewsPendingBanner({ count }: { count: number }) {
  return (
    <Link
      href={REVIEWS_PATH}
      className="flex min-h-11 items-center gap-3 rounded-2xl border bg-card p-3 text-sm hover:bg-muted"
    >
      <TriangleAlert className="size-5 shrink-0" aria-hidden="true" />
      <span className="flex flex-1 flex-col">
        <span>Por revisar ({count})</span>
        <span className="text-xs text-muted-foreground">Movimientos que bank-sync no pudo decidir</span>
      </span>
      <span className="flex items-center gap-1 font-medium">
        Revisar <ChevronRight className="size-4" aria-hidden="true" />
      </span>
    </Link>
  );
}
