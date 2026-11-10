import { ReceiptsList } from "@/components/receipts/receipts-list";
import { decodeReceiptCursor } from "@/lib/receipts";
import { requireUser } from "@/server/auth";
import { listReceipts } from "@/server/receipts";

export async function ReceiptsSection({
  searchParams,
}: Pick<PageProps<"/tickets">, "searchParams">) {
  const userId = await requireUser();
  const raw = await searchParams;
  const c = raw.cursor;
  const cursor = decodeReceiptCursor(Array.isArray(c) ? c[0] : c);
  const page = await listReceipts(userId, cursor);
  return <ReceiptsList items={page.items} cursor={cursor} nextCursor={page.nextCursor} />;
}
