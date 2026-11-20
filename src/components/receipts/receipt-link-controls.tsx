"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { linkReceiptAction, unlinkReceiptAction } from "@/app/actions/receipts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/money";
import { formatFxRate } from "@/lib/receipt-formats/fx";
import type { ReceiptLinkOption } from "@/lib/receipts";
import { formatTransactionDate } from "@/lib/transactions";

export function ReceiptUnlinkButton({ receiptId }: { receiptId: string }) {
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);

  function confirmUnlink() {
    startTransition(async () => {
      const r = await unlinkReceiptAction({ receiptId });
      setOpen(false);
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    });
  }

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={<Button variant="ghost" size="sm" disabled={pending} />}>
        Desenlazar
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>¿Desenlazar el ticket?</AlertDialogTitle>
          <AlertDialogDescription>
            El movimiento no se modifica. Si el ticket tiene un único movimiento candidato, la
            próxima corrida de receipts-sync puede volver a enlazarlo.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancelar</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={pending} onClick={confirmUnlink}>
            Desenlazar
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function ReceiptLinkOptions({
  receiptId,
  receiptCurrency,
  options,
}: {
  receiptId: string;
  receiptCurrency: string;
  options: ReceiptLinkOption[];
}) {
  const [pending, startTransition] = useTransition();

  function link(transactionId: string) {
    startTransition(async () => {
      const r = await linkReceiptAction({ receiptId, transactionId });
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    });
  }

  return (
    <ul className="flex flex-col divide-y">
      {options.map((o) => (
        <li key={o.transactionId} className="flex items-center justify-between gap-3 py-2">
          <div className="flex min-w-0 flex-col text-sm">
            <span>
              {formatTransactionDate(o.occurredAt)} · {o.accountName} ·{" "}
              <span className="font-medium tabular-nums">
                {formatMoney(o.amountMinor, o.currency)}
              </span>
            </span>
            <span className="truncate text-xs text-muted-foreground">{o.note ?? "Sin glosa"}</span>
            {o.fxRateMicro !== null ? (
              <span className="text-xs text-muted-foreground">
                {formatFxRate(o.fxRateMicro, receiptCurrency, o.currency)}
              </span>
            ) : null}
          </div>
          <Button size="sm" disabled={pending} onClick={() => link(o.transactionId)}>
            Enlazar
          </Button>
        </li>
      ))}
    </ul>
  );
}
