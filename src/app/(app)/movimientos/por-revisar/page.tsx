import Link from "next/link";
import { Suspense } from "react";
import { ReviewsSection } from "@/components/reviews/reviews-section";
import { TransactionsSkeleton } from "@/components/transactions/transactions-skeleton";
import { buttonVariants } from "@/components/ui/button";

export const metadata = { title: "Por revisar" };

export default function PorRevisarPage({ searchParams }: PageProps<"/movimientos/por-revisar">) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Por revisar</h1>
          <p className="text-sm text-muted-foreground">
            Movimientos que bank-sync no pudo decidir solo. Resuélvelos para que el saldo cuadre con
            el banco.
          </p>
        </div>
        <Link href="/movimientos" className={buttonVariants({ variant: "ghost", size: "sm" })}>
          ← Movimientos
        </Link>
      </div>
      <Suspense fallback={<TransactionsSkeleton />}>
        <ReviewsSection searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
