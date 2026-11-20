"use client";

import Link from "next/link";
import { Dialog } from "@base-ui/react/dialog";
import { useId, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { saveTransactionAction } from "@/app/actions/transactions";
import { CategoryIcon } from "@/components/categories/category-icon";
import { AmountKeypad } from "@/components/quick-entry/amount-keypad";
import { quickEntryHandle } from "@/components/quick-entry/quick-entry-handle";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  applyAmountKey,
  evaluateAmountExpression,
  expressionHasOperator,
  formatAmountExpression,
  trimIncompleteExpression,
  type AmountKey,
} from "@/lib/amount-expression";
import { buildSuggestionCategorizer, suggestCategoryId } from "@/lib/category-suggestions";
import { currencyExponent, formatMinorForInput, formatMoney, type CurrencyCode } from "@/lib/money";
import { addDays } from "@/lib/periods";
import {
  LAST_ACCOUNT_STORAGE_KEY,
  pickInitialAccountId,
  pickInitialCategoryId,
  type QuickEntryAccount,
  type QuickEntryPayload,
} from "@/lib/quick-entry";
import {
  TRANSACTION_NOTE_MAX,
  type CategoryOption,
  type TransactionFormField,
} from "@/lib/transactions";
import type { HistoryRow } from "@/lib/sync-engine/categorize";
import { cn } from "@/lib/utils";

type FormProps = {
  accounts: QuickEntryAccount[];
  categories: CategoryOption[];
  preferredCurrency: string;
  today: string;
  suggestionHistory: HistoryRow[];
};

/** Sheet de ingreso rápido: lo abren los `QuickEntryTrigger` (botones −/+ e íconos de categoría). */
export function QuickEntrySheet(props: FormProps) {
  return (
    <Dialog.Root handle={quickEntryHandle}>
      {({ payload }) => (payload ? <QuickEntryForm payload={payload} {...props} /> : null)}
    </Dialog.Root>
  );
}

function readLastAccountId(): string | null {
  try {
    return localStorage.getItem(LAST_ACCOUNT_STORAGE_KEY);
  } catch {
    return null;
  }
}

function QuickEntryForm({
  payload,
  accounts,
  categories,
  preferredCurrency,
  today,
  suggestionHistory,
}: FormProps & { payload: QuickEntryPayload }) {
  const uid = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const displayRef = useRef<HTMLDivElement>(null);

  const [expression, setExpression] = useState("");
  const [accountId, setAccountId] = useState(() =>
    pickInitialAccountId(accounts, preferredCurrency, readLastAccountId()),
  );
  const [categoryId, setCategoryId] = useState(() =>
    pickInitialCategoryId(categories, payload.type, payload.categoryId),
  );
  // Si se abrió desde el ícono de una categoría, el usuario ya eligió: la nota no la cambia.
  const [categoryTouched, setCategoryTouched] = useState(payload.categoryId !== null);
  const [suggestedId, setSuggestedId] = useState<string | null>(null);
  const categorizer = useMemo(
    () => buildSuggestionCategorizer(categories, suggestionHistory),
    [categories, suggestionHistory],
  );
  const [occurredAt, setOccurredAt] = useState(today);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  const [showAllCategories, setShowAllCategories] = useState(payload.expandCategories ?? false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<TransactionFormField, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [amountNotice, setAmountNotice] = useState<string | null>(null);
  // Última expresión por moneda: se restaura al volver a esa moneda. Solo se muta en handlers.
  const [exprByCurrency] = useState(() => new Map<string, string>());
  const [isPending, startTransition] = useTransition();

  const account = accounts.find((a) => a.id === accountId);
  const currency: CurrencyCode = account?.currency ?? "CLP";
  const exp = currencyExponent(currency);
  const preview = evaluateAmountExpression(trimIncompleteExpression(expression), currency);
  const typeCategories = categories.filter((c) => c.kind === payload.type && !c.archived);
  const canSave = !isPending && preview.ok && !!accountId && !!categoryId;
  const isExpense = payload.type === "expense";
  const kindWord = isExpense ? "gasto" : "ingreso";

  const shownAmount = formatMoney(preview.ok ? preview.minor : 0, currency);
  const amountError =
    fieldErrors.amount ?? (expression !== "" && !preview.ok ? preview.error : undefined);

  function press(k: AmountKey) {
    setExpression((e) => applyAmountKey(e, k, currency));
    setAmountNotice(null);
    setFieldErrors((fe) => (fe.amount ? { ...fe, amount: undefined } : fe));
  }

  function equals() {
    if (preview.ok) setExpression(formatMinorForInput(preview.minor, currency));
  }

  function changeNote(value: string) {
    setNote(value);
    if (categoryTouched) return;
    const id = suggestCategoryId(
      categorizer,
      payload.type,
      value,
      new Set(typeCategories.map((c) => c.id)),
    );
    if (id) {
      setCategoryId(id);
      setSuggestedId(id);
    } else if (suggestedId !== null) {
      setCategoryId(pickInitialCategoryId(categories, payload.type, null));
      setSuggestedId(null);
    }
  }

  function changeAccount(nextId: string) {
    const next = accounts.find((a) => a.id === nextId)?.currency;
    const prev = account?.currency;
    setAccountId(nextId);
    if (prev && next && prev !== next) {
      if (expression !== "") exprByCurrency.set(prev, expression);
      const restored = exprByCurrency.get(next) ?? "";
      setExpression(restored);
      setAmountNotice(
        restored === "" && expression !== ""
          ? `La cuenta está en ${next}. Vuelve a ingresar el monto.`
          : null,
      );
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLFormElement>) {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const t = e.target as HTMLElement;
    const inField =
      t.closest("textarea, select") !== null ||
      (t instanceof HTMLInputElement && t.type !== "radio" && t.type !== "checkbox");
    if (inField) return; // en la nota y la fecha se escribe normal

    const key = e.key;
    if (/^[0-9]$/.test(key)) {
      e.preventDefault();
      press(key as AmountKey);
    } else if (key === "," || key === ".") {
      e.preventDefault();
      press(",");
    } else if (key === "+") {
      e.preventDefault();
      press("+");
    } else if (key === "-" || key === "−") {
      e.preventDefault();
      press("-");
    } else if (key === "Backspace") {
      e.preventDefault();
      press("backspace");
    } else if (key === "=") {
      e.preventDefault();
      equals();
    } else if (key === "Enter") {
      if (t.tagName === "BUTTON") return; // activa la tecla enfocada (nativo)
      e.preventDefault();
      formRef.current?.requestSubmit();
    }
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const r = evaluateAmountExpression(trimIncompleteExpression(expression), currency);
    if (!r.ok) {
      setFieldErrors({ amount: r.error });
      return;
    }
    const fd = new FormData();
    fd.set("type", payload.type);
    fd.set("accountId", accountId);
    fd.set("categoryId", categoryId);
    fd.set("amount", formatMinorForInput(r.minor, currency));
    fd.set("occurredAt", occurredAt);
    fd.set("note", note.trim());
    startTransition(async () => {
      const res = await saveTransactionAction(fd);
      if (res.ok) {
        try {
          localStorage.setItem(LAST_ACCOUNT_STORAGE_KEY, accountId);
        } catch {
          // sin almacenamiento: solo se pierde la preselección
        }
        toast.success(isExpense ? "Gasto registrado" : "Ingreso registrado");
        quickEntryHandle.close();
      } else {
        setFieldErrors(res.fieldErrors ?? {});
        setFormError(res.message);
        if (res.fieldErrors?.note) setNoteOpen(true);
      }
    });
  }

  const spokenExpression = expressionHasOperator(expression)
    ? formatAmountExpression(expression).replaceAll(" − ", " menos ").replaceAll(" + ", " más ")
    : null;

  return (
    <SheetContent
      side="bottom"
      initialFocus={displayRef}
      className="inset-x-0 mx-auto max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-2xl border-x-0 pb-[max(1rem,env(safe-area-inset-bottom))] sm:border-x"
    >
      <form
        ref={formRef}
        onSubmit={handleSubmit}
        onKeyDown={handleKeyDown}
        className="flex flex-col gap-4 px-4"
      >
        <SheetHeader className="px-0">
          <SheetTitle>{isExpense ? "Nuevo gasto" : "Nuevo ingreso"}</SheetTitle>
          <SheetDescription className="sr-only">
            Escribe el monto con el teclado. Puedes sumar y restar.
          </SheetDescription>
        </SheetHeader>

        <div>
          <div
            ref={displayRef}
            tabIndex={-1}
            className="rounded-2xl bg-muted/50 px-4 py-3 text-right outline-none"
          >
            <output
              id={`${uid}-amount`}
              aria-live="polite"
              aria-atomic="true"
              className={cn(
                "block font-semibold tabular-nums leading-none",
                shownAmount.length > 12 ? "text-[32px]" : "text-[40px]",
                expression === "" && "text-muted-foreground",
              )}
            >
              {shownAmount}
              {spokenExpression ? <span className="sr-only"> ({spokenExpression})</span> : null}
            </output>
            {expressionHasOperator(expression) ? (
              <p aria-hidden="true" className="mt-1 text-sm tabular-nums text-muted-foreground">
                {formatAmountExpression(expression)}
              </p>
            ) : null}
          </div>
          <p
            id={`${uid}-amount-error`}
            aria-live="polite"
            className="mt-1 min-h-5 text-sm text-destructive"
          >
            {amountError}
          </p>
          {amountNotice ? (
            <p className="text-sm text-amber-700 dark:text-amber-400">{amountNotice}</p>
          ) : null}
        </div>

        <div className="flex flex-col gap-3">
          <AmountKeypad decimalEnabled={exp > 0} onKey={press} onEquals={equals} />
          <Button
            type="submit"
            disabled={!canSave}
            className={cn(
              "h-14 w-full cursor-pointer rounded-2xl text-base font-semibold",
              isExpense
                ? "bg-expense text-expense-foreground hover:bg-expense/90"
                : "bg-income text-income-foreground hover:bg-income/90",
            )}
          >
            {isPending ? "Guardando…" : "Guardar"}
          </Button>
          {formError ? (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          ) : null}
        </div>

        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-sm font-medium">Cuenta</legend>
          {accounts.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No tienes cuentas activas.{" "}
              <Link href="/cuentas" className="underline">
                Ir a Cuentas
              </Link>
            </p>
          ) : (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {accounts.map((a) => (
                <label
                  key={a.id}
                  className="inline-flex min-h-11 shrink-0 cursor-pointer items-center rounded-full border px-3 text-sm has-[:checked]:bg-primary has-[:checked]:text-primary-foreground has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring"
                >
                  <input
                    type="radio"
                    name="accountId"
                    value={a.id}
                    checked={accountId === a.id}
                    onChange={() => changeAccount(a.id)}
                    className="sr-only"
                  />
                  {a.name} · {a.currency}
                </label>
              ))}
            </div>
          )}
          {fieldErrors.accountId ? (
            <p className="text-sm text-destructive">{fieldErrors.accountId}</p>
          ) : null}
        </fieldset>

        <fieldset className="flex flex-col gap-1.5">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <legend className="text-sm font-medium">Categoría</legend>
            {typeCategories.length > 5 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="min-h-11 cursor-pointer"
                aria-expanded={showAllCategories}
                aria-controls={`${uid}-categories`}
                onClick={() => setShowAllCategories((v) => !v)}
              >
                {showAllCategories ? "Ver menos" : "Ver todas"}
              </Button>
            ) : null}
          </div>
          {typeCategories.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No tienes categorías de {kindWord} activas.{" "}
              <Link href="/categorias" className="underline">
                Crear categoría
              </Link>
            </p>
          ) : (
            <div
              id={`${uid}-categories`}
              className={cn(showAllCategories ? "grid grid-cols-4 gap-2" : "flex gap-2 overflow-x-auto pb-1")}
            >
              {typeCategories.map((c) => (
                <label
                  key={c.id}
                  className="flex w-16 shrink-0 cursor-pointer flex-col items-center gap-1 rounded-xl p-1 has-[:checked]:bg-muted has-[:checked]:ring-2 has-[:checked]:ring-primary has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring"
                >
                  <input
                    type="radio"
                    name="categoryId"
                    value={c.id}
                    checked={categoryId === c.id}
                    onChange={() => {
                      setCategoryId(c.id);
                      setCategoryTouched(true);
                      setSuggestedId(null);
                    }}
                    className="sr-only"
                  />
                  <CategoryIcon icon={c.icon} color={c.color} className="size-12" iconClassName="size-6" />
                  <span className="w-full truncate text-center text-xs">{c.name}</span>
                </label>
              ))}
            </div>
          )}
          {suggestedId && suggestedId === categoryId ? (
            <p aria-live="polite" className="text-sm text-muted-foreground">
              Sugerida: «{typeCategories.find((c) => c.id === suggestedId)?.name}», según tus
              movimientos anteriores. Puedes cambiarla.
            </p>
          ) : null}
          {fieldErrors.categoryId ? (
            <p className="text-sm text-destructive">{fieldErrors.categoryId}</p>
          ) : null}
        </fieldset>

        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11 cursor-pointer"
              aria-pressed={occurredAt === today}
              onClick={() => setOccurredAt(today)}
            >
              Hoy
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11 cursor-pointer"
              aria-pressed={occurredAt === addDays(today, -1)}
              onClick={() => setOccurredAt(addDays(today, -1))}
            >
              Ayer
            </Button>
            <Label htmlFor={`${uid}-date`} className="sr-only">
              Fecha
            </Label>
            <Input
              id={`${uid}-date`}
              type="date"
              value={occurredAt}
              onChange={(e) => setOccurredAt(e.target.value)}
              className="h-11 w-auto"
              aria-invalid={!!fieldErrors.occurredAt}
            />
          </div>
          {fieldErrors.occurredAt ? (
            <p className="text-sm text-destructive">{fieldErrors.occurredAt}</p>
          ) : null}
        </div>

        <div className="flex flex-col gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-11 w-fit cursor-pointer"
            aria-expanded={noteOpen}
            aria-controls={`${uid}-note-wrap`}
            onClick={() => setNoteOpen((v) => !v)}
          >
            {noteOpen ? "Ocultar nota" : "Agregar nota"}
          </Button>
          {noteOpen ? (
            <div id={`${uid}-note-wrap`} className="flex flex-col gap-1.5">
              <Label htmlFor={`${uid}-note`}>Nota (opcional)</Label>
              <Input
                id={`${uid}-note`}
                maxLength={TRANSACTION_NOTE_MAX}
                value={note}
                onChange={(e) => changeNote(e.target.value)}
                aria-invalid={!!fieldErrors.note}
              />
              {fieldErrors.note ? <p className="text-sm text-destructive">{fieldErrors.note}</p> : null}
            </div>
          ) : null}
        </div>
      </form>
    </SheetContent>
  );
}
