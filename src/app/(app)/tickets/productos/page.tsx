import Link from "next/link";
import { Suspense } from "react";
import { ProductsSection } from "@/components/receipts/products-section";
import { ProductsSkeleton } from "@/components/receipts/receipts-skeleton";
import { buttonVariants } from "@/components/ui/button";

export const metadata = { title: "Productos" };

export default function ProductsPage({ searchParams }: PageProps<"/tickets/productos">) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Productos</h1>
          <p className="text-sm text-muted-foreground">Lo que más compras según tus tickets.</p>
        </div>
        <Link href="/tickets" className={buttonVariants({ variant: "ghost", size: "sm" })}>
          ← Tickets
        </Link>
      </div>
      <Suspense fallback={<ProductsSkeleton />}>
        <ProductsSection searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
