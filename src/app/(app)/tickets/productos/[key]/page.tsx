import Link from "next/link";
import { Suspense } from "react";
import { ProductSection } from "@/components/receipts/product-section";
import { ProductDetailSkeleton } from "@/components/receipts/receipts-skeleton";
import { buttonVariants } from "@/components/ui/button";

export const metadata = { title: "Producto" };

export default function ProductPage({ params }: PageProps<"/tickets/productos/[key]">) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h1 className="text-2xl font-semibold">Producto</h1>
        <Link href="/tickets/productos" className={buttonVariants({ variant: "ghost", size: "sm" })}>
          ← Productos
        </Link>
      </div>
      <Suspense fallback={<ProductDetailSkeleton />}>
        <ProductSection params={params} />
      </Suspense>
    </div>
  );
}
