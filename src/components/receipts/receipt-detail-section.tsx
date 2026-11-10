import { notFound } from "next/navigation";
import { ReceiptDetail } from "@/components/receipts/receipt-detail";
import { receiptIdSchema } from "@/lib/receipts";
import { requireUser } from "@/server/auth";
import { getReceiptDetail } from "@/server/receipts";

export async function ReceiptDetailSection({
  params,
}: Pick<PageProps<"/tickets/[id]">, "params">) {
  const userId = await requireUser();
  const { id } = await params;
  const parsed = receiptIdSchema.safeParse(id);
  if (!parsed.success) notFound();
  const receipt = await getReceiptDetail(userId, parsed.data);
  if (!receipt) notFound();
  return <ReceiptDetail receipt={receipt} />;
}
