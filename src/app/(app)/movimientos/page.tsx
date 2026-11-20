import { FileUp, Inbox, ListChecks, ReceiptText } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { DuplicatesLink, DuplicatesLinkBase } from "@/components/duplicates/duplicates-link";
import { buttonVariants } from "@/components/ui/button";
import { TransactionsSection } from "@/components/transactions/transactions-section";
import { TransactionsSkeleton } from "@/components/transactions/transactions-skeleton";

export const metadata = { title: "Movimientos" };

export default function MovimientosPage({ searchParams }: PageProps<"/movimientos">) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Movimientos</h1>
          <p className="text-sm text-muted-foreground">Registra tus ingresos, gastos y transferencias.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/movimientos/por-revisar"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <ListChecks aria-hidden="true" /> Por revisar
          </Link>
          <Link
            href="/movimientos/por-categorizar"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <Inbox aria-hidden="true" /> Por categorizar
          </Link>
          <Suspense fallback={<DuplicatesLinkBase count={null} />}>
            <DuplicatesLink searchParams={searchParams} />
          </Suspense>
          <Link
            href="/movimientos/importar"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <FileUp aria-hidden="true" /> Importar
          </Link>
          <Link href="/tickets" className={buttonVariants({ variant: "outline", size: "sm" })}>
            <ReceiptText aria-hidden="true" /> Tickets
          </Link>
        </div>
      </div>
      <Suspense fallback={<TransactionsSkeleton />}>
        <TransactionsSection searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
