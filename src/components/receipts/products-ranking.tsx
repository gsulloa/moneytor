import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatMoney } from "@/lib/money";
import {
  PRODUCT_RANKING_LIMIT,
  formatWeightKg,
  pluralize,
  productHref,
  type ProductRankingRow,
} from "@/lib/receipts";

export function ProductsRanking({ rows }: { rows: ProductRankingRow[] }) {
  if (rows.length === 0) {
    return (
      <Card>
        <CardContent className="text-sm text-muted-foreground">
          <p>No hay productos en este periodo.</p>
        </CardContent>
      </Card>
    );
  }
  return (
    <Card>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="text-right">#</TableHead>
              <TableHead>Producto</TableHead>
              <TableHead className="text-right">Visitas</TableHead>
              <TableHead className="text-right">Cantidad</TableHead>
              <TableHead className="text-right">Gasto</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r, i) => (
              <TableRow key={`${r.productKey}-${r.currency}`}>
                <TableCell className="text-right tabular-nums">{i + 1}</TableCell>
                <TableCell className="whitespace-normal">
                  <Link
                    href={productHref(r.productKey)}
                    className="underline-offset-4 hover:underline"
                  >
                    {r.description}
                  </Link>
                </TableCell>
                <TableCell className="text-right tabular-nums">{r.visits}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {pluralize(r.units, "unidad", "unidades")}
                  {r.weightG !== null ? (
                    <span className="block text-xs text-muted-foreground">
                      {formatWeightKg(r.weightG)}
                    </span>
                  ) : null}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatMoney(r.spentMinor, r.currency)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell colSpan={5}>Top {PRODUCT_RANKING_LIMIT} productos</TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </CardContent>
    </Card>
  );
}
