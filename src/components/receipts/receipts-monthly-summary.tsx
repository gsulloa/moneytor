import { MonthBars } from "@/components/receipts/month-bars";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatMoney } from "@/lib/money";
import { monthBarSlots, pluralize, type ReceiptMonthRow } from "@/lib/receipts";

export function ReceiptsMonthlySummary({
  rows,
  monthKeys,
}: {
  rows: ReceiptMonthRow[];
  monthKeys: string[];
}) {
  if (rows.length === 0) return null;
  const currencies = [...new Set(rows.map((r) => r.currency))];
  return (
    <>
      {currencies.map((currency) => (
        <Card key={currency}>
          <CardHeader>
            <CardTitle>
              Últimos 12 meses{currencies.length > 1 ? ` · ${currency}` : ""}
            </CardTitle>
            <CardDescription>Gasto, visitas y ticket medio por mes</CardDescription>
          </CardHeader>
          <CardContent>
            <MonthBars
              currency={currency}
              label={`Gasto mensual en tickets (${currency})`}
              bars={monthBarSlots(monthKeys, rows, currency).map(({ month, row }) => ({
                month,
                valueMinor: row?.spentMinor ?? 0,
                maxMinor: row?.maxSpentMinor ?? 0,
                detail: row
                  ? `${pluralize(row.visits, "visita", "visitas")} · ticket medio ${formatMoney(row.avgTicketMinor, currency)}`
                  : null,
              }))}
            />
          </CardContent>
        </Card>
      ))}
    </>
  );
}
