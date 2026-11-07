"use client";

import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { saveBudgetAction } from "@/app/actions/budgets";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import {
  BUDGET_PERIOD_LABELS,
  BUDGET_PERIODS,
  type BudgetCategoryOption,
  type BudgetFormField,
  type BudgetListItem,
} from "@/lib/budgets";
import {
  CURRENCIES,
  CURRENCY_CODES,
  DEFAULT_CURRENCY,
  formatMinorForInput,
} from "@/lib/money";

type FieldErrors = Partial<Record<BudgetFormField, string>>;

export function BudgetFormDialog({
  budget,
  categories,
  defaultCurrency,
  referenceDate,
  trigger,
}: {
  budget?: BudgetListItem;
  categories?: BudgetCategoryOption[];
  defaultCurrency?: string;
  referenceDate?: string;
  trigger: React.ReactElement;
}) {
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setFieldErrors({});
      setFormError(null);
    }
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    startTransition(async () => {
      const res = await saveBudgetAction(formData);
      if (res.ok) {
        toast.success(res.message);
        setOpen(false);
        setFieldErrors({});
        setFormError(null);
      } else {
        setFieldErrors(res.fieldErrors ?? {});
        setFormError(res.message);
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger render={trigger} />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{budget ? "Editar presupuesto" : "Nuevo presupuesto"}</DialogTitle>
          <DialogDescription>
            Fija un límite de gasto por categoría para cada semana o cada mes.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {budget ? <input type="hidden" name="id" value={budget.id} /> : null}
          {!budget && referenceDate ? (
            <input type="hidden" name="referenceDate" value={referenceDate} />
          ) : null}

          <div className="flex flex-col gap-1.5">
            {budget ? (
              <>
                <span className="text-sm font-medium">Categoría</span>
                <p className="text-sm">{budget.categoryName}</p>
                <p className="text-xs text-muted-foreground">
                  La categoría no se puede cambiar. Para otra categoría, crea un presupuesto nuevo.
                </p>
              </>
            ) : (
              <>
                <Label htmlFor={`${uid}-category`}>Categoría</Label>
                <NativeSelect
                  id={`${uid}-category`}
                  className="w-full"
                  name="categoryId"
                  required
                  defaultValue=""
                  aria-invalid={!!fieldErrors.categoryId}
                >
                  <NativeSelectOption value="" disabled>
                    Elige una categoría
                  </NativeSelectOption>
                  {(categories ?? []).map((c) => (
                    <NativeSelectOption key={c.id} value={c.id}>
                      {c.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </>
            )}
            {fieldErrors.categoryId ? (
              <p className="text-sm text-destructive">{fieldErrors.categoryId}</p>
            ) : null}
          </div>

          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 text-sm font-medium">Periodo</legend>
            <div className="grid grid-cols-2 gap-2">
              {BUDGET_PERIODS.map((value) => (
                <label
                  key={value}
                  className="flex cursor-pointer items-center justify-center rounded-lg border px-3 py-1.5 text-sm has-[:checked]:bg-primary has-[:checked]:text-primary-foreground has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
                >
                  <input
                    type="radio"
                    name="period"
                    value={value}
                    defaultChecked={(budget?.period ?? "monthly") === value}
                    className="peer sr-only"
                  />
                  {BUDGET_PERIOD_LABELS[value]}
                </label>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              Las semanas van de lunes a domingo; los meses, del 1 al último día.
            </p>
            {fieldErrors.period ? (
              <p className="text-sm text-destructive">{fieldErrors.period}</p>
            ) : null}
          </fieldset>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${uid}-currency`}>Moneda</Label>
            <NativeSelect
              id={`${uid}-currency`}
              className="w-full"
              name="currency"
              defaultValue={budget?.currency ?? defaultCurrency ?? DEFAULT_CURRENCY}
              aria-invalid={!!fieldErrors.currency}
            >
              {CURRENCY_CODES.map((code) => (
                <NativeSelectOption key={code} value={code}>
                  {`${code} · ${CURRENCIES[code].label}`}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <p className="text-xs text-muted-foreground">
              Solo cuentan los gastos de cuentas en esta moneda.
            </p>
            {fieldErrors.currency ? (
              <p className="text-sm text-destructive">{fieldErrors.currency}</p>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${uid}-amount`}>Monto límite</Label>
            <Input
              id={`${uid}-amount`}
              name="amount"
              inputMode="decimal"
              autoComplete="off"
              required
              placeholder="100.000"
              defaultValue={
                budget ? formatMinorForInput(budget.amountMinor, budget.currency) : ""
              }
              aria-invalid={!!fieldErrors.amount}
            />
            <p className="text-xs text-muted-foreground">Ej.: 100.000 o 1.234,56.</p>
            {fieldErrors.amount ? (
              <p className="text-sm text-destructive">{fieldErrors.amount}</p>
            ) : null}
          </div>

          {formError ? (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          ) : null}

          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>
              Cancelar
            </DialogClose>
            <Button type="submit" disabled={isPending}>
              {isPending ? "Guardando…" : budget ? "Guardar cambios" : "Crear presupuesto"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
