"use client";

import { useState } from "react";
import { Pencil } from "lucide-react";
import { updateAccountAction } from "@/app/actions/accounts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import type { AccountListItem } from "@/lib/accounts";
import { AccountForm } from "./account-form";

export function EditAccountDialog({ account }: { account: AccountListItem }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="ghost" size="sm" />}>
        <Pencil aria-hidden="true" /> Editar
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Editar cuenta</DialogTitle>
          <DialogDescription>Cambia el nombre, el tipo o el saldo inicial.</DialogDescription>
        </DialogHeader>
        {open && (
          <AccountForm
            action={updateAccountAction}
            account={account}
            submitLabel="Guardar cambios"
            onSuccess={() => setOpen(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
