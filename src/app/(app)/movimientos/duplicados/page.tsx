import Link from "next/link";
import { Suspense } from "react";
import { DuplicatesSection } from "@/components/duplicates/duplicates-section";
import { TransactionsSkeleton } from "@/components/transactions/transactions-skeleton";
import { buttonVariants } from "@/components/ui/button";

export const metadata = { title: "Posibles duplicados" };

export default function DuplicadosPage() {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Posibles duplicados</h1>
          <p className="text-sm text-muted-foreground">
            Movimientos de la misma cuenta, tipo y monto, con fecha a 1 día como máximo y la misma
            glosa (últimos 13 meses). Decide tú: algunos son cobros reales repetidos.
          </p>
        </div>
        <Link href="/movimientos" className={buttonVariants({ variant: "ghost", size: "sm" })}>
          ← Movimientos
        </Link>
      </div>
      <Suspense fallback={<TransactionsSkeleton />}>
        <DuplicatesSection />
      </Suspense>
    </div>
  );
}
