"use client";

import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { saveTransferAction } from "@/app/actions/transfers";
import { useTransactionOptions } from "@/components/transactions/transaction-options";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { formatMinorForInput } from "@/lib/money";
import {
  TRANSACTION_NOTE_MAX,
  todayIsoDate,
  transferLegs,
  type TransactionListItem,
  type TransferFormField,
} from "@/lib/transactions";

type FieldErrors = Partial<Record<TransferFormField, string>>;

export function TransferFormDialog({
  transfer,
  trigger,
}: {
  transfer?: TransactionListItem;
  trigger: React.ReactElement;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={trigger} />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{transfer ? "Editar transferencia" : "Nueva transferencia"}</DialogTitle>
        </DialogHeader>
        {open ? <TransferForm transfer={transfer} onDone={() => setOpen(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function TransferForm({
  transfer,
  onDone,
}: {
  transfer?: TransactionListItem;
  onDone: () => void;
}) {
  const { accounts } = useTransactionOptions();
  const uid = useId();
  const legs = transfer ? transferLegs(transfer) : null;
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const accountOptions = accounts.filter(
    (a) => !a.archived || a.id === legs?.from.accountId || a.id === legs?.to.accountId,
  );
  const [fromId, setFromId] = useState<string>(
    legs?.from.accountId ?? accountOptions.find((a) => !a.archived)?.id ?? "",
  );
  const [toId, setToId] = useState<string>(
    legs?.to.accountId ??
      accountOptions.find((a) => !a.archived && a.id !== fromId)?.id ??
      "",
  );
  const [amount, setAmount] = useState(() =>
    legs ? formatMinorForInput(legs.from.amountMinor, legs.from.currency) : "",
  );
  const [amountIn, setAmountIn] = useState(() =>
    legs && legs.from.currency !== legs.to.currency
      ? formatMinorForInput(legs.to.amountMinor, legs.to.currency)
      : "",
  );
  // Último monto escrito por moneda (origen y destino): al volver a una moneda se restaura.
  // Maps mutables creados una vez; solo se mutan en handlers.
  const [amountsFrom] = useState(
    () =>
      new Map<string, string>(
        legs
          ? [[legs.from.currency, formatMinorForInput(legs.from.amountMinor, legs.from.currency)]]
          : [],
      ),
  );
  const [amountsIn] = useState(
    () =>
      new Map<string, string>(
        legs && legs.from.currency !== legs.to.currency
          ? [[legs.to.currency, formatMinorForInput(legs.to.amountMinor, legs.to.currency)]]
          : [],
      ),
  );
  const [amountNotice, setAmountNotice] = useState<string | null>(null);
  const [amountInNotice, setAmountInNotice] = useState<string | null>(null);
  const [occurredAt] = useState(() => transfer?.occurredAt ?? todayIsoDate());

  const fromCur = accountOptions.find((a) => a.id === fromId)?.currency;
  const toCur = accountOptions.find((a) => a.id === toId)?.currency;
  const sameCurrency = fromCur === toCur;
  const sameAccount = !!fromId && fromId === toId;

  function changeFrom(nextId: string) {
    const next = accountOptions.find((a) => a.id === nextId)?.currency;
    setFromId(nextId);
    if (fromCur && next && fromCur !== next) {
      if (amount.trim() !== "") amountsFrom.set(fromCur, amount);
      const restored = amountsFrom.get(next) ?? "";
      setAmount(restored);
      setAmountNotice(
        restored === "" && amount.trim() !== ""
          ? `La cuenta está en ${next}. Vuelve a ingresar el monto.`
          : null,
      );
    }
  }

  function changeTo(nextId: string) {
    const next = accountOptions.find((a) => a.id === nextId)?.currency;
    setToId(nextId);
    if (toCur && next && toCur !== next) {
      if (amountIn.trim() !== "") amountsIn.set(toCur, amountIn);
      const restored = amountsIn.get(next) ?? "";
      setAmountIn(restored);
      setAmountInNotice(
        restored === "" && amountIn.trim() !== ""
          ? `La cuenta está en ${next}. Vuelve a ingresar el monto.`
          : null,
      );
    }
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    startTransition(async () => {
      const res = await saveTransferAction(formData);
      if (res.ok) {
        toast.success(res.message);
        onDone();
      } else {
        setFieldErrors(res.fieldErrors ?? {});
        setFormError(res.message);
      }
    });
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      {transfer?.transferGroupId ? (
        <input type="hidden" name="groupId" value={transfer.transferGroupId} />
      ) : null}

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-from`}>Desde</Label>
        <NativeSelect
          id={`${uid}-from`}
          className="w-full"
          name="fromAccountId"
          value={fromId}
          onChange={(e) => changeFrom(e.target.value)}
          aria-invalid={!!fieldErrors.fromAccountId}
        >
          {accountOptions.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} · {a.currency}
              {a.archived ? " (archivada)" : ""}
            </option>
          ))}
        </NativeSelect>
        {fieldErrors.fromAccountId ? (
          <p className="text-sm text-destructive">{fieldErrors.fromAccountId}</p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-to`}>Hacia</Label>
        <NativeSelect
          id={`${uid}-to`}
          className="w-full"
          name="toAccountId"
          value={toId}
          onChange={(e) => changeTo(e.target.value)}
          aria-invalid={!!fieldErrors.toAccountId || sameAccount}
        >
          {accountOptions.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} · {a.currency}
              {a.archived ? " (archivada)" : ""}
            </option>
          ))}
        </NativeSelect>
        {sameAccount ? (
          <p className="text-sm text-destructive">Elige una cuenta distinta a la de origen.</p>
        ) : null}
        {fieldErrors.toAccountId ? (
          <p className="text-sm text-destructive">{fieldErrors.toAccountId}</p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-amount`}>
          {sameCurrency ? `Monto (${fromCur ?? ""})` : `Monto enviado (${fromCur ?? ""})`}
        </Label>
        <Input
          id={`${uid}-amount`}
          name="amount"
          inputMode="decimal"
          autoComplete="off"
          required
          placeholder="5.000"
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value);
            setAmountNotice(null);
          }}
          aria-invalid={!!fieldErrors.amount}
        />
        <p className="text-xs text-muted-foreground">Ej.: 5.000 o 1.234,56.</p>
        {amountNotice ? (
          <p className="text-sm text-amber-600 dark:text-amber-400">{amountNotice}</p>
        ) : null}
        {fieldErrors.amount ? (
          <p className="text-sm text-destructive">{fieldErrors.amount}</p>
        ) : null}
      </div>

      {!sameCurrency ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${uid}-amount-in`}>{`Monto recibido (${toCur ?? ""})`}</Label>
          <Input
            id={`${uid}-amount-in`}
            name="amountIn"
            inputMode="decimal"
            autoComplete="off"
            required
            placeholder="5.000"
            value={amountIn}
            onChange={(e) => {
              setAmountIn(e.target.value);
              setAmountInNotice(null);
            }}
            aria-invalid={!!fieldErrors.amountIn}
          />
          <p className="text-xs text-muted-foreground">
            Sin conversión automática: ingresa cuánto sale y cuánto llega.
          </p>
          {amountInNotice ? (
            <p className="text-sm text-amber-600 dark:text-amber-400">{amountInNotice}</p>
          ) : null}
          {fieldErrors.amountIn ? (
            <p className="text-sm text-destructive">{fieldErrors.amountIn}</p>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-date`}>Fecha</Label>
        <Input
          id={`${uid}-date`}
          type="date"
          name="occurredAt"
          required
          defaultValue={occurredAt}
          aria-invalid={!!fieldErrors.occurredAt}
        />
        {fieldErrors.occurredAt ? (
          <p className="text-sm text-destructive">{fieldErrors.occurredAt}</p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-note`}>Nota (opcional)</Label>
        <Input
          id={`${uid}-note`}
          name="note"
          maxLength={TRANSACTION_NOTE_MAX}
          defaultValue={transfer?.note ?? ""}
          aria-invalid={!!fieldErrors.note}
        />
        {fieldErrors.note ? <p className="text-sm text-destructive">{fieldErrors.note}</p> : null}
      </div>

      {formError ? (
        <p role="alert" className="text-sm text-destructive">
          {formError}
        </p>
      ) : null}

      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>Cancelar</DialogClose>
        <Button type="submit" disabled={isPending || !fromId || !toId || sameAccount}>
          {isPending ? "Guardando…" : "Guardar"}
        </Button>
      </DialogFooter>
    </form>
  );
}
