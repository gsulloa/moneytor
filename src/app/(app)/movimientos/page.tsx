import { Suspense } from "react";
import { TransactionsSection } from "@/components/transactions/transactions-section";
import { TransactionsSkeleton } from "@/components/transactions/transactions-skeleton";

export const metadata = { title: "Movimientos" };

export default function MovimientosPage({ searchParams }: PageProps<"/movimientos">) {
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-2xl font-semibold">Movimientos</h1>
        <p className="text-sm text-muted-foreground">Registra tus ingresos, gastos y transferencias.</p>
      </div>
      <Suspense fallback={<TransactionsSkeleton />}>
        <TransactionsSection searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
