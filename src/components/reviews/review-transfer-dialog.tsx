"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { formatMoney } from "@/lib/money";
import type { ResolveReviewInput, ReviewInboxItem } from "@/lib/sync-reviews";
import { formatTransactionDate, type AccountOption } from "@/lib/transactions";

export function ReviewTransferDialog({
  item,
  accounts,
  onOpenChange,
  onSubmit,
  pending,
}: {
  item: ReviewInboxItem | null;
  accounts: AccountOption[];
  onOpenChange: (open: boolean) => void;
  onSubmit: (payload: ResolveReviewInput) => void;
  pending: boolean;
}) {
  return (
    <Dialog open={item !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        {item ? (
          <TransferForm
            key={item.id}
            item={item}
            accounts={accounts}
            onSubmit={onSubmit}
            pending={pending}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function TransferForm({
  item,
  accounts,
  onSubmit,
  pending,
}: {
  item: ReviewInboxItem;
  accounts: AccountOption[];
  onSubmit: (payload: ResolveReviewInput) => void;
  pending: boolean;
}) {
  const uid = useId();
  const [accountId, setAccountId] = useState("");
  const [amount, setAmount] = useState("");
  const others = accounts.filter((a) => a.id !== item.accountId);
  const target = others.find((a) => a.id === accountId);
  const sameCurrency = !target || target.currency === item.currency;
  const out = item.direction === "out";

  return (
    <>
      <DialogHeader>
        <DialogTitle>Transferencia a otra cuenta</DialogTitle>
        <DialogDescription>
          {out ? "Sale de" : "Llega a"} «{item.accountName}» el {formatTransactionDate(item.occurredAt)}:{" "}
          {formatMoney(item.amountMinor, item.currency)}. Elige la otra cuenta.
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-account`}>{out ? "Hacia" : "Desde"}</Label>
          <NativeSelect
            id={`${uid}-account`}
            className="w-full"
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
          >
            <option value="">Elige una cuenta</option>
            {others.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({a.currency})
              </option>
            ))}
          </NativeSelect>
        </div>
        {target && !sameCurrency ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${uid}-amount`}>
              Monto que {out ? "llegó a" : "salió de"} la otra cuenta ({target.currency})
            </Label>
            <Input
              id={`${uid}-amount`}
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Ingresa el monto exacto de esa cuenta; así bank-sync la enlazará.
            </p>
          </div>
        ) : target ? (
          <p className="text-sm text-muted-foreground">
            Monto: {formatMoney(item.amountMinor, item.currency)}
          </p>
        ) : null}
      </div>
      <DialogFooter>
        <Button
          disabled={pending || accountId === ""}
          onClick={() =>
            onSubmit({
              action: "transfer_account",
              reviewId: item.id,
              accountId,
              amount: sameCurrency ? undefined : amount,
            })
          }
        >
          Crear transferencia
        </Button>
      </DialogFooter>
    </>
  );
}
