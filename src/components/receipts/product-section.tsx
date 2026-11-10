import { notFound } from "next/navigation";
import { ProductDetail } from "@/components/receipts/product-detail";
import { lastMonthKeys, monthsBackStart, todayInTimeZone } from "@/lib/periods";
import { RECEIPT_SUMMARY_MONTHS, parseProductKeyParam } from "@/lib/receipts";
import { requireUser } from "@/server/auth";
import { getProductHistory } from "@/server/receipts";

export async function ProductSection({
  params,
}: Pick<PageProps<"/tickets/productos/[key]">, "params">) {
  const userId = await requireUser();
  const today = todayInTimeZone();
  const { key: raw } = await params;
  const key = parseProductKeyParam(raw);
  if (key === null) notFound();
  const history = await getProductHistory(
    userId,
    key,
    monthsBackStart(today, RECEIPT_SUMMARY_MONTHS),
  );
  if (history === null) notFound();
  return (
    <ProductDetail history={history} monthKeys={lastMonthKeys(today, RECEIPT_SUMMARY_MONTHS)} />
  );
}
