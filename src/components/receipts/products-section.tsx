import { ProductsFilters } from "@/components/receipts/products-filters";
import { ProductsRanking } from "@/components/receipts/products-ranking";
import { todayInTimeZone } from "@/lib/periods";
import { parseProductsSearchParams } from "@/lib/receipts";
import { requireUser } from "@/server/auth";
import { listTopProducts } from "@/server/receipts";

export async function ProductsSection({
  searchParams,
}: Pick<PageProps<"/tickets/productos">, "searchParams">) {
  const userId = await requireUser();
  const today = todayInTimeZone();
  const params = parseProductsSearchParams(await searchParams, today);
  const rows = await listTopProducts(userId, params.range, params.orden);
  return (
    <div className="flex flex-col gap-4">
      <ProductsFilters params={params} />
      <ProductsRanking rows={rows} />
    </div>
  );
}
