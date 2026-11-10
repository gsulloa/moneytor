import { FoodBudgetCard } from "@/components/receipts/food-budget-card";
import { ReceiptsList } from "@/components/receipts/receipts-list";
import { ReceiptsMonthlySummary } from "@/components/receipts/receipts-monthly-summary";
import { lastMonthKeys, monthsBackStart, todayInTimeZone } from "@/lib/periods";
import { RECEIPT_SUMMARY_MONTHS, decodeReceiptCursor, findFoodBudget } from "@/lib/receipts";
import { requireUser } from "@/server/auth";
import { listBudgetsWithProgress } from "@/server/budgets";
import { getReceiptMonthlySummary, listReceipts } from "@/server/receipts";

export async function ReceiptsSection({
  searchParams,
}: Pick<PageProps<"/tickets">, "searchParams">) {
  const userId = await requireUser();
  const today = todayInTimeZone();
  const raw = await searchParams;
  const c = raw.cursor;
  const cursor = decodeReceiptCursor(Array.isArray(c) ? c[0] : c);

  if (cursor !== null) {
    const page = await listReceipts(userId, cursor);
    return (
      <div className="flex flex-col gap-4">
        <ReceiptsList items={page.items} cursor={cursor} nextCursor={page.nextCursor} />
      </div>
    );
  }

  const [page, summary, budgets] = await Promise.all([
    listReceipts(userId, null),
    getReceiptMonthlySummary(userId, monthsBackStart(today, RECEIPT_SUMMARY_MONTHS)),
    listBudgetsWithProgress(userId, today),
  ]);
  const food = findFoodBudget(budgets);
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <ReceiptsMonthlySummary
          rows={summary}
          monthKeys={lastMonthKeys(today, RECEIPT_SUMMARY_MONTHS)}
        />
        {food ? <FoodBudgetCard budget={food} /> : null}
      </div>
      <ReceiptsList items={page.items} cursor={null} nextCursor={page.nextCursor} />
    </div>
  );
}
