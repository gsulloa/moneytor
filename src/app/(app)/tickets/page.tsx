import { ShoppingBasket } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { ReceiptsSection } from "@/components/receipts/receipts-section";
import { ReceiptsSkeleton } from "@/components/receipts/receipts-skeleton";
import { buttonVariants } from "@/components/ui/button";

export const metadata = { title: "Tickets" };

export default function TicketsPage({ searchParams }: PageProps<"/tickets">) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Tickets</h1>
          <p className="text-sm text-muted-foreground">Tickets de compra importados y su detalle.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/tickets/productos" className={buttonVariants({ variant: "outline", size: "sm" })}>
            <ShoppingBasket aria-hidden="true" />
            Productos
          </Link>
          <Link href="/movimientos" className={buttonVariants({ variant: "ghost", size: "sm" })}>
            ← Movimientos
          </Link>
        </div>
      </div>
      <Suspense fallback={<ReceiptsSkeleton />}>
        <ReceiptsSection searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
