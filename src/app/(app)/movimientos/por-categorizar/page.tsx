import Link from "next/link";
import { Suspense } from "react";
import { CategorizeSection } from "@/components/categorize/categorize-section";
import { TransactionsSkeleton } from "@/components/transactions/transactions-skeleton";
import { buttonVariants } from "@/components/ui/button";

export const metadata = { title: "Por categorizar" };

export default function PorCategorizarPage({
  searchParams,
}: PageProps<"/movimientos/por-categorizar">) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Por categorizar</h1>
          <p className="text-sm text-muted-foreground">
            Asigna una categoría a los movimientos importados o sin categoría.
          </p>
        </div>
        <Link href="/movimientos" className={buttonVariants({ variant: "ghost", size: "sm" })}>
          ← Movimientos
        </Link>
      </div>
      <Suspense fallback={<TransactionsSkeleton />}>
        <CategorizeSection searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
