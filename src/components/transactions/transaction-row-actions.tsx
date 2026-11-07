"use client";

import { Pencil, Trash2 } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { deleteTransactionAction } from "@/app/actions/transactions";
import { deleteTransferAction } from "@/app/actions/transfers";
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
    </div>
  );
}
