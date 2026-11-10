import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { formatFxRateOn } from "@/lib/receipt-formats/fx";
import {
  formatReceiptDate,
  formatReceiptTime,
  formatWeightKg,
  merchantLabel,
  paymentMethodLabel,
  pluralize,
  productHref,
  type ReceiptDetail as ReceiptDetailData,
} from "@/lib/receipts";
import { buildMovimientosHref } from "@/lib/transactions";

export function ReceiptDetail({ receipt }: { receipt: ReceiptDetailData }) {
  const time = formatReceiptTime(receipt.purchasedTime);
  const { link, currency } = receipt;
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>{merchantLabel(receipt.merchant)}</CardTitle>
          <CardDescription>
            {formatReceiptDate(receipt.purchasedOn)}
            {time ? ` · ${time}` : ""}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Tienda</dt>
            <dd>Tienda {receipt.storeCode}</dd>
            <dt className="text-muted-foreground">Total</dt>
            <dd className="font-semibold tabular-nums">
              {formatMoney(receipt.totalMinor, currency)}
            </dd>
            <dt className="text-muted-foreground">Medio de pago</dt>
            <dd>{paymentMethodLabel(receipt.paymentMethod)}</dd>
            <dt className="text-muted-foreground">Movimiento</dt>
            <dd>
              {link ? (
                <Link
                  className="underline underline-offset-4"
                  href={buildMovimientosHref({ from: link.occurredAt, to: link.occurredAt })}
                >
                  Enlazado a {link.accountName} el {formatReceiptDate(link.occurredAt)}
                </Link>
              ) : (
                <span className="text-muted-foreground">Sin movimiento enlazado</span>
              )}
            </dd>
            {link &&
            link.fxRateMicro !== null &&
            link.accountCurrency !== "" &&
            link.accountCurrency !== currency ? (
              <>
                <dt className="text-muted-foreground">Tipo de cambio</dt>
                <dd className="tabular-nums">
                  {formatFxRateOn(link.fxRateMicro, currency, link.accountCurrency, link.occurredAt)}
                </dd>
              </>
            ) : null}
          </dl>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Productos</CardTitle>
          <CardDescription>{pluralize(receipt.items.length, "línea", "líneas")}</CardDescription>
        </CardHeader>
        <CardContent>
          {receipt.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">Este ticket no tiene líneas.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-right">Cant.</TableHead>
                  <TableHead>Descripción</TableHead>
                  <TableHead className="text-right">P. unit.</TableHead>
                  <TableHead className="text-right">Importe</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {receipt.items.map((it) => (
                  <TableRow key={it.lineNo}>
                    <TableCell className="text-right tabular-nums">{it.quantity}</TableCell>
                    <TableCell className="whitespace-normal">
                      <Link
                        href={productHref(it.productKey)}
                        className="underline-offset-4 hover:underline"
                      >
                        {it.description}
                      </Link>
                      {it.weightG !== null ? (
                        <span className="block text-xs text-muted-foreground">
                          {formatWeightKg(it.weightG)}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {it.unitPriceMinor === null
                        ? "—"
                        : it.weightG !== null
                          ? `${formatMoney(it.unitPriceMinor, currency)}/kg`
                          : formatMoney(it.unitPriceMinor, currency)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatMoney(it.totalMinor, currency)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell colSpan={3}>Total</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMoney(receipt.totalMinor, currency)}
                  </TableCell>
                </TableRow>
              </TableFooter>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
