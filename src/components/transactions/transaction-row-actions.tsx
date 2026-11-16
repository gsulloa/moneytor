"use client";

import { ArrowLeftRight, HandCoins, Pencil, RotateCcw, Trash2, Undo2 } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { unlinkRefundsAction } from "@/app/actions/reversals";
import { deleteTransactionAction } from "@/app/actions/transactions";
import { revertConversionAction } from "@/app/actions/transfer-conversions";
import { deleteTransferAction } from "@/app/actions/transfers";
import { ConvertTransferDialog } from "@/components/transactions/convert-transfer-dialog";
import { RefundDialog } from "@/components/transactions/refund-dialog";
import { TransactionFormDialog } from "@/components/transactions/transaction-form-dialog";
import { TransferFormDialog } from "@/components/transactions/transfer-form-dialog";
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
import { transferLegs, type TransactionListItem } from "@/lib/transactions";

export function TransactionRowActions({ transaction }: { transaction: TransactionListItem }) {
  const [pending, startTransition] = useTransition();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [revertOpen, setRevertOpen] = useState(false);

  const isTransfer = transaction.type === "transfer";
  const groupId = transaction.transferGroupId;
  if (isTransfer && !groupId) return null;

  function confirmDelete() {
    startTransition(async () => {
      const r =
        isTransfer && groupId
          ? await deleteTransferAction(groupId)
          : await deleteTransactionAction(transaction.id);
      setConfirmOpen(false);
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    });
  }

  function revertConversion() {
    if (!groupId) return;
    startTransition(async () => {
      const r = await revertConversionAction(groupId);
      setRevertOpen(false);
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    });
  }

  function unlinkRefund() {
    startTransition(async () => {
      const r = await unlinkRefundsAction({ incomeIds: [transaction.id] });
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    });
  }

  return (
    <div className="flex items-center gap-1">
      {isTransfer ? (
        transferLegs(transaction) ? (
          <TransferFormDialog
            transfer={transaction}
            trigger={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Editar transferencia"
                disabled={pending}
              >
                <Pencil />
              </Button>
            }
          />
        ) : null
      ) : (
        <TransactionFormDialog
          transaction={transaction}
          trigger={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Editar movimiento"
              disabled={pending}
            >
              <Pencil />
            </Button>
          }
        />
      )}
      {transaction.type === "expense" ? (
        <RefundDialog
          expense={transaction}
          trigger={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Vincular devolución…"
              title="Vincular devolución…"
              disabled={pending}
            >
              <HandCoins />
            </Button>
          }
        />
      ) : null}
      {(transaction.type === "income" || transaction.type === "expense") && !transaction.reversal ? (
        <ConvertTransferDialog
          transaction={transaction}
          trigger={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Convertir en transferencia"
              title="Convertir en transferencia"
              disabled={pending}
            >
              <ArrowLeftRight />
            </Button>
          }
        />
      ) : null}
      {isTransfer && transaction.appConverted && groupId ? (
        <AlertDialog open={revertOpen} onOpenChange={setRevertOpen}>
          <AlertDialogTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Volver a ingreso/gasto"
                title="Volver a ingreso/gasto"
                disabled={pending}
              />
            }
          >
            <RotateCcw />
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>¿Volver a ingreso/gasto?</AlertDialogTitle>
              <AlertDialogDescription>
                Cada movimiento vuelve a ser gasto o ingreso con su categoría anterior (o «Por
                categorizar»). Si la conversión creó la otra pata, se elimina, salvo que bank-sync ya
                la haya enlazado: en ese caso queda como movimiento suelto.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancelar</AlertDialogCancel>
              <AlertDialogAction disabled={pending} onClick={revertConversion}>
                Volver
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
      {transaction.type === "income" && transaction.reversal ? (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Quitar devolución"
          title="Quitar devolución"
          disabled={pending}
          onClick={unlinkRefund}
        >
          <Undo2 />
        </Button>
      ) : null}
      {transaction.reversal ? null : (
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={isTransfer ? "Eliminar transferencia" : "Eliminar movimiento"}
              disabled={pending}
            />
          }
        >
          <Trash2 />
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {isTransfer ? "¿Eliminar esta transferencia?" : "¿Eliminar este movimiento?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {isTransfer
                ? "Se eliminarán ambos movimientos y se recalcularán los saldos de las dos cuentas. Esta acción no se puede deshacer."
                : "Se recalculará el saldo de la cuenta. Esta acción no se puede deshacer."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={pending} onClick={confirmDelete}>
              Eliminar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      )}
    </div>
  );
}
