import Link from "next/link";
import { Suspense } from "react";
import { ReceiptDetailSection } from "@/components/receipts/receipt-detail-section";
import { ReceiptDetailSkeleton } from "@/components/receipts/receipts-skeleton";
import { buttonVariants } from "@/components/ui/button";

export const metadata = { title: "Ticket" };

export default function TicketPage({ params }: PageProps<"/tickets/[id]">) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h1 className="text-2xl font-semibold">Ticket</h1>
        <Link href="/tickets" className={buttonVariants({ variant: "ghost", size: "sm" })}>
          ← Tickets
        </Link>
      </div>
      <Suspense fallback={<ReceiptDetailSkeleton />}>
        <ReceiptDetailSection params={params} />
      </Suspense>
    </div>
  );
}
