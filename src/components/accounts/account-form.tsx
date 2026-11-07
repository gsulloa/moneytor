"use client";

import { useActionState, useEffect, useId } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import {
  ACCOUNT_NAME_MAX,
  ACCOUNT_TYPES,
  ACCOUNT_TYPE_LABELS,
  initialAccountFormState,
  type AccountFormState,
  type AccountListItem,
} from "@/lib/accounts";
import { CURRENCIES, CURRENCY_CODES, DEFAULT_CURRENCY, formatMinorForInput } from "@/lib/money";

type Props = {
  action: (prev: AccountFormState, formData: FormData) => Promise<AccountFormState>;
  account?: AccountListItem;
  submitLabel: string;
  onSuccess?: () => void;
};

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} className="text-xs text-destructive">
      {message}
    </p>
  );
}

export function AccountForm({ action, account, submitLabel, onSuccess }: Props) {
  const [state, formAction, pending] = useActionState(action, initialAccountFormState);
  const uid = useId();

  useEffect(() => {
    if (state.status === "success") {
      toast.success(state.message);
      onSuccess?.();
    }
    // Solo reacciona a un nuevo estado (cada action devuelve un objeto nuevo).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  const errorState = state.status === "error" ? state : undefined;
  const values = errorState?.values;
  const fieldErrors = errorState?.fieldErrors;
  const currencyLocked = account?.hasTransactions ?? false;

  return (
    <form action={formAction} className="flex flex-col gap-4">
      {account && <input type="hidden" name="id" value={account.id} />}
      {errorState && (
        <p role="alert" className="text-sm text-destructive">
          {errorState.message}
        </p>
      )}

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-name`}>Nombre</Label>
        <Input
          id={`${uid}-name`}
          name="name"
          required
          maxLength={ACCOUNT_NAME_MAX}
          defaultValue={values?.name ?? account?.name ?? ""}
          aria-invalid={!!fieldErrors?.name}
        />
        <FieldError id={`${uid}-name-error`} message={fieldErrors?.name} />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-type`}>Tipo</Label>
        <NativeSelect
          className="w-full"
          id={`${uid}-type`}
          name="type"
          defaultValue={values?.type ?? account?.type ?? "bank"}
          aria-invalid={!!fieldErrors?.type}
        >
          {ACCOUNT_TYPES.map((t) => (
            <NativeSelectOption key={t} value={t}>
              {ACCOUNT_TYPE_LABELS[t]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <FieldError id={`${uid}-type-error`} message={fieldErrors?.type} />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-currency`}>Moneda</Label>
        <NativeSelect
          className="w-full"
          id={`${uid}-currency`}
          name="currency"
          defaultValue={values?.currency ?? account?.currency ?? DEFAULT_CURRENCY}
          disabled={currencyLocked}
          aria-invalid={!!fieldErrors?.currency}
        >
          {CURRENCY_CODES.map((code) => (
            <NativeSelectOption key={code} value={code}>
              {`${code} · ${CURRENCIES[code].label}`}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {currencyLocked && account && (
          <>
            <input type="hidden" name="currency" value={account.currency} />
            <p className="text-xs text-muted-foreground">
              No se puede cambiar: la cuenta tiene movimientos.
            </p>
          </>
        )}
        <FieldError id={`${uid}-currency-error`} message={fieldErrors?.currency} />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${uid}-balance`}>Saldo inicial</Label>
        <Input
          id={`${uid}-balance`}
          name="initialBalance"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          defaultValue={
            values?.initialBalance ??
            (account ? formatMinorForInput(account.initialBalanceMinor, account.currency) : "")
          }
          aria-invalid={!!fieldErrors?.initialBalance}
        />
        <p className="text-xs text-muted-foreground">
          Ej.: 100.000 o 1.234,56. Usa - para saldos negativos (deuda de tarjeta).
        </p>
        <FieldError id={`${uid}-balance-error`} message={fieldErrors?.initialBalance} />
      </div>

      <Button type="submit" disabled={pending}>
        {pending ? "Guardando…" : submitLabel}
      </Button>
    </form>
  );
}
