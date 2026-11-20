"use client";

import Link from "next/link";
import { useId, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { saveTransactionAction } from "@/app/actions/transactions";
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
import { buildSuggestionCategorizer, suggestCategoryId } from "@/lib/category-suggestions";
import { formatMinorForInput } from "@/lib/money";
import {
  ENTRY_TYPES,
  ENTRY_TYPE_LABELS,
  TRANSACTION_NOTE_MAX,
  todayIsoDate,
  type EntryType,
  type TransactionFormField,
  type TransactionListItem,
} from "@/lib/transactions";

type FieldErrors = Partial<Record<TransactionFormField, string>>;

export function TransactionFormDialog({
  transaction,
  trigger,
}: {
  transaction?: TransactionListItem;
  trigger: React.ReactElement;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={trigger} />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{transaction ? "Editar movimiento" : "Nuevo movimiento"}</DialogTitle>
        </DialogHeader>
        {open ? (
          <TransactionForm transaction={transaction} onDone={() => setOpen(false)} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function TransactionForm({
  transaction,
  onDone,
}: {
  transaction?: TransactionListItem;
  onDone: () => void;
}) {
  const { accounts, categories, suggestionHistory } = useTransactionOptions();
  const uid = useId();
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const accountOptions = accounts.filter((a) => !a.archived || a.id === transaction?.account.id);
  const categoriesFor = (t: EntryType) =>
    categories.filter(
      (c) => c.kind === t && (!c.archived || c.id === transaction?.category?.id),
    );

  const [type, setType] = useState<EntryType>(
    transaction && transaction.type !== "transfer" ? transaction.type : "expense",
  );
  const [accountId, setAccountId] = useState<string>(
    transaction?.account.id ?? accountOptions.find((a) => !a.archived)?.id ?? "",
  );
  const [categoryId, setCategoryId] = useState<string>(
    transaction?.category?.id ?? categoriesFor(type)[0]?.id ?? "",
  );
  // Al editar nunca se sugiere; al crear, la sugerencia es un valor por defecto hasta que el usuario elige.
  const [categoryTouched, setCategoryTouched] = useState(transaction !== undefined);
  const [suggestedId, setSuggestedId] = useState<string | null>(null);
  const [noteText, setNoteText] = useState(transaction?.note ?? "");
  const categorizer = useMemo(
    () => buildSuggestionCategorizer(categories, suggestionHistory),
    [categories, suggestionHistory],
  );
  const [occurredAt] = useState(() => transaction?.occurredAt ?? todayIsoDate());
  const [amount, setAmount] = useState(() =>
    transaction ? formatMinorForInput(transaction.amountMinor, transaction.account.currency) : "",
  );
  const [amountNotice, setAmountNotice] = useState<string | null>(null);
  // Último monto escrito por moneda: al volver a una moneda se restaura (al editar, se siembra con el original).
  // Map mutable creado una vez; solo se muta en handlers.
  const [amountsByCurrency] = useState(
    () =>
      new Map<string, string>(
        transaction
          ? [
              [
                transaction.account.currency,
                formatMinorForInput(transaction.amountMinor, transaction.account.currency),
              ],
            ]
          : [],
      ),
  );

  const categoryOptions = categoriesFor(type);
  const selectedAccount = accountOptions.find((a) => a.id === accountId);

  function changeAccount(nextId: string) {
    const prev = selectedAccount?.currency;
    const next = accountOptions.find((a) => a.id === nextId)?.currency;
    setAccountId(nextId);
    if (prev && next && prev !== next) {
      if (amount.trim() !== "") amountsByCurrency.set(prev, amount);
      const restored = amountsByCurrency.get(next) ?? "";
      setAmount(restored);
      setAmountNotice(
        restored === "" && amount.trim() !== ""
          ? `La cuenta está en ${next}. Vuelve a ingresar el monto.`
          : null,
      );
    }
  }

  function suggestFor(t: EntryType, note: string) {
    if (categoryTouched) return;
    const id = suggestCategoryId(
      categorizer,
      t,
      note,
      new Set(categoriesFor(t).filter((c) => !c.archived).map((c) => c.id)),
    );
    if (id) {
      setCategoryId(id);
      setSuggestedId(id);
    } else if (suggestedId !== null) {
      setCategoryId(categoriesFor(t)[0]?.id ?? "");
      setSuggestedId(null);
    }
  }

  function changeType(next: EntryType) {
    setType(next);
    const options = categoriesFor(next);
    if (!options.some((c) => c.id === categoryId)) {
      setCategoryId(options[0]?.id ?? "");
    }
    suggestFor(next, noteText);
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    startTransition(async () => {
      const res = await saveTransactionAction(formData);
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
      {transaction ? <input type="hidden" name="id" value={transaction.id} /> : null}

      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-sm font-medium">Tipo</legend>
        <div className="grid grid-cols-2 gap-2">
          {ENTRY_TYPES.map((value) => (
            <label
              key={value}
              className="flex cursor-pointer items-center justify-center rounded-lg border px-3 py-1.5 text-sm has-[:checked]:bg-primary has-[:checked]:text-primary-foreground has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
            >
              <input
                type="radio"
                name="type"
                value={value}
                checked={type === value}
                onChange={() => changeType(value)}
                className="peer sr-only"
              />
              {ENTRY_TYPE_LABELS[value]}
            </label>
          ))}
        </div>
        {fieldErrors.type ? <p className="text-sm text-destructive">{fieldErrors.type}</p> : null}
      </fieldset>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-account`}>Cuenta</Label>
        <NativeSelect
          id={`${uid}-account`}
          className="w-full"
          name="accountId"
          value={accountId}
          onChange={(e) => changeAccount(e.target.value)}
          aria-invalid={!!fieldErrors.accountId}
        >
          {accountOptions.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} · {a.currency}
              {a.archived ? " (archivada)" : ""}
            </option>
          ))}
        </NativeSelect>
        {fieldErrors.accountId ? (
          <p className="text-sm text-destructive">{fieldErrors.accountId}</p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-category`}>Categoría</Label>
        {categoryOptions.length > 0 ? (
          <NativeSelect
            id={`${uid}-category`}
            className="w-full"
            name="categoryId"
            value={categoryId}
            onChange={(e) => {
              setCategoryId(e.target.value);
              setCategoryTouched(true);
              setSuggestedId(null);
            }}
            aria-invalid={!!fieldErrors.categoryId}
          >
            {categoryOptions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.archived ? " (archivada)" : ""}
              </option>
            ))}
          </NativeSelect>
        ) : (
          <p className="text-sm text-muted-foreground">
            No tienes categorías de {ENTRY_TYPE_LABELS[type].toLowerCase()} activas.{" "}
            <Link href="/categorias" className="underline">
              Crear categoría
            </Link>
          </p>
        )}
        {suggestedId && suggestedId === categoryId ? (
          <p aria-live="polite" className="text-xs text-muted-foreground">
            Sugerida según tus movimientos anteriores. Puedes cambiarla.
          </p>
        ) : null}
        {fieldErrors.categoryId ? (
          <p className="text-sm text-destructive">{fieldErrors.categoryId}</p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-amount`}>{`Monto (${selectedAccount?.currency ?? ""})`}</Label>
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
          defaultValue={transaction?.note ?? ""}
          onChange={(e) => {
            setNoteText(e.target.value);
            suggestFor(type, e.target.value);
          }}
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
        <Button type="submit" disabled={isPending || !accountId || !categoryId}>
          {isPending ? "Guardando…" : "Guardar"}
        </Button>
      </DialogFooter>
    </form>
  );
}
