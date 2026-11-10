import Link from "next/link";
import { MonthBars } from "@/components/receipts/month-bars";
import { ProductPriceChart } from "@/components/receipts/product-price-chart";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatMoney } from "@/lib/money";
import {
  formatReceiptDate,
  formatWeightKg,
  monthBarSlots,
  pluralize,
  type ProductHistory,
} from "@/lib/receipts";

export function ProductDetail({
  history,
  monthKeys,
}: {
  history: ProductHistory;
  monthKeys: string[];
}) {
  const { points, months } = history;
  const latest = points[points.length - 1];
  const currencies = [...new Set(months.map((m) => m.currency))];
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>{latest.description}</CardTitle>
          <CardDescription>
            Evolución del precio (últimas {pluralize(points.length, "compra", "compras")})
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ProductPriceChart history={history} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Gasto mensual (últimos 12 meses)</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {currencies.length === 0 ? (
            <p className="text-sm text-muted-foreground">Sin compras en los últimos 12 meses.</p>
          ) : (
            currencies.map((currency) => (
              <MonthBars
                key={currency}
                currency={currency}
                label={`Gasto mensual del producto (${currency})`}
                bars={monthBarSlots(monthKeys, months, currency).map(({ month, row }) => ({
                  month,
                  valueMinor: row?.spentMinor ?? 0,
                  maxMinor: row?.maxSpentMinor ?? 0,
                  detail: row ? pluralize(row.units, "unidad", "unidades") : null,
                }))}
              />
            ))
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Compras</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Fecha</TableHead>
                <TableHead className="text-right">Cantidad</TableHead>
                <TableHead className="text-right">Precio</TableHead>
                <TableHead className="text-right">Importe</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {[...points].reverse().map((p) => (
                <TableRow key={`${p.receiptId}-${p.purchasedOn}-${p.totalMinor}-${p.priceMinor}`}>
                  <TableCell>
                    <Link
                      href={`/tickets/${p.receiptId}`}
                      className="underline-offset-4 hover:underline"
                    >
                      {formatReceiptDate(p.purchasedOn)}
                    </Link>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {p.weightG !== null ? formatWeightKg(p.weightG) : p.quantity}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMoney(p.priceMinor, p.currency)}
                    {p.perKg ? "/kg" : ""}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMoney(p.totalMinor, p.currency)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
