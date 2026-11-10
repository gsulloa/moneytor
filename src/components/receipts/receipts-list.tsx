import { ReceiptText } from "lucide-react";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { formatMoney } from "@/lib/money";
import {
  buildTicketsHref,
  formatReceiptDate,
  formatReceiptTime,
  merchantLabel,
  pluralize,
  type ReceiptCursor,
  type ReceiptListItem,
} from "@/lib/receipts";

export function ReceiptsList({
  items,
  cursor,
  nextCursor,
}: {
  items: ReceiptListItem[];
  cursor: ReceiptCursor | null;
  nextCursor: ReceiptCursor | null;
}) {
  if (items.length === 0) {
    return (
      <Card>
        <CardContent className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
          {cursor === null ? (
            <p>Aún no tienes tickets importados.</p>
          ) : (
            <>
              <p>No hay más tickets.</p>
              <Link
                href={buildTicketsHref()}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                Volver a los más recientes
              </Link>
            </>
          )}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <Card>
        <CardContent>
          <ul className="divide-y">
            {items.map((r) => {
              const time = formatReceiptTime(r.purchasedTime);
              return (
                <li key={r.id}>
                  <Link
                    href={`/tickets/${r.id}`}
                    className="flex items-center gap-3 rounded-md py-2 hover:bg-muted/50"
                  >
                    <span
                      aria-hidden="true"
                      className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted"
                    >
                      <ReceiptText className="size-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">
                        {merchantLabel(r.merchant)} · Tienda {r.storeCode}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {formatReceiptDate(r.purchasedOn)}
                        {time ? ` · ${time}` : ""} · {pluralize(r.lineCount, "línea", "líneas")} ·{" "}
                        {pluralize(r.units, "unidad", "unidades")}
                        {r.transactionId === null ? " · Sin movimiento enlazado" : ""}
                      </p>
                    </div>
                    <span className="font-semibold whitespace-nowrap tabular-nums">
                      {formatMoney(r.totalMinor, r.currency)}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </CardContent>
      </Card>
      <div className="flex justify-between">
        {cursor ? (
          <Link
            href={buildTicketsHref()}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Volver a los más recientes
          </Link>
        ) : (
          <span />
        )}
        {nextCursor ? (
          <Link
            href={buildTicketsHref(nextCursor)}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Ver más
          </Link>
        ) : null}
      </div>
    </div>
  );
}
