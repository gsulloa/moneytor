"use client";

import { useState, useTransition } from "react";
import { Archive, ArchiveRestore, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  archiveAccountAction,
  deleteAccountAction,
  unarchiveAccountAction,
} from "@/app/actions/accounts";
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
import type { AccountActionResult, AccountListItem } from "@/lib/accounts";
import { AdjustBalanceDialog } from "./adjust-balance-dialog";
import { EditAccountDialog } from "./edit-account-dialog";
import { UpdateValueDialog } from "./update-value-dialog";

export function AccountRowActions({ account }: { account: AccountListItem }) {
  const [pending, startTransition] = useTransition();
  const [deleteOpen, setDeleteOpen] = useState(false);

  function run(fn: () => Promise<AccountActionResult>) {
    startTransition(async () => {
      const r = await fn();
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-1">
      {!account.archived && <EditAccountDialog account={account} />}
      {!account.archived && <AdjustBalanceDialog account={account} />}
      {!account.archived && account.type === "other" && <UpdateValueDialog account={account} />}
      {account.archived ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={pending}
          onClick={() => run(() => unarchiveAccountAction(account.id))}
        >
          <ArchiveRestore aria-hidden="true" /> Desarchivar
        </Button>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          disabled={pending}
          onClick={() => run(() => archiveAccountAction(account.id))}
        >
          <Archive aria-hidden="true" /> Archivar
        </Button>
      )}
      {!account.hasTransactions && (
        <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
          <AlertDialogTrigger render={<Button variant="ghost" size="sm" />}>
            <Trash2 aria-hidden="true" /> Eliminar
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>¿Eliminar la cuenta «{account.name}»?</AlertDialogTitle>
              <AlertDialogDescription>Esta acción no se puede deshacer.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancelar</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={pending}
                onClick={() => {
                  run(() => deleteAccountAction(account.id));
                  setDeleteOpen(false);
                }}
              >
                Eliminar
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {account.hasTransactions && !account.archived && (
        <span className="hidden text-xs text-muted-foreground sm:inline">
          Con movimientos: solo se puede archivar.
        </span>
      )}
    </div>
  );
}
