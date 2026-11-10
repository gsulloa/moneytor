import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MAX_RANGE_DAYS } from "@/lib/periods";
import {
  formatReceiptDate,
  productsHref,
  type ProductOrder,
  type ProductsParams,
} from "@/lib/receipts";

const ORDER_LINKS: { orden: ProductOrder; label: string }[] = [
  { orden: "gasto", label: "Por gasto" },
  { orden: "frecuencia", label: "Por visitas" },
];

export function ProductsFilters({ params }: { params: ProductsParams }) {
  const { range, orden, isDefaultRange } = params;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {ORDER_LINKS.map((o) => {
          const active = o.orden === orden;
          return (
            <Link
              key={o.orden}
              href={productsHref({ orden: o.orden, range: isDefaultRange ? null : range })}
              aria-current={active ? "true" : undefined}
              className={buttonVariants({ variant: active ? "secondary" : "outline", size: "sm" })}
            >
              {o.label}
            </Link>
          );
        })}
      </div>
      <form method="get" action="/tickets/productos" className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="orden" value={orden} />
        <div className="flex flex-col gap-1">
          <Label htmlFor="products-desde">Desde</Label>
          <Input id="products-desde" type="date" name="desde" defaultValue={range.start} />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="products-hasta">Hasta</Label>
          <Input id="products-hasta" type="date" name="hasta" defaultValue={range.end} />
        </div>
        <Button type="submit" size="sm" variant="outline">
          Aplicar
        </Button>
        {!isDefaultRange ? (
          <Link
            href={productsHref({ orden })}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            Últimos 12 meses
          </Link>
        ) : null}
      </form>
      <p className="text-xs text-muted-foreground">
        {`${formatReceiptDate(range.start)} – ${formatReceiptDate(range.end)} · máximo ${MAX_RANGE_DAYS} días`}
      </p>
    </div>
  );
}
