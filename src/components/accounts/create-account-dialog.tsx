"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { createAccountAction } from "@/app/actions/accounts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { AccountForm } from "./account-form";

export function CreateAccountDialog() {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button />}>
        <Plus aria-hidden="true" /> Nueva cuenta
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Nueva cuenta</DialogTitle>
          <DialogDescription>
            Banco, tarjeta, efectivo o billetera. Cada cuenta tiene su propia moneda.
          </DialogDescription>
        </DialogHeader>
        {open && (
          <AccountForm
            action={createAccountAction}
            submitLabel="Crear cuenta"
            onSuccess={() => setOpen(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
