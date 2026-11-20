"use client";

import { useState, useTransition } from "react";
import { TrendingUp } from "lucide-react";
import { toast } from "sonner";
import { updateAccountValueAction } from "@/app/actions/accounts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { AccountListItem } from "@/lib/accounts";
import { formatMoney, formatSignedMoney, isCurrencyCode, parseMoneyInput } from "@/lib/money";
import { todayInTimeZone } from "@/lib/periods";
import { previewValuation } from "@/lib/valuations";

export function UpdateValueDialog({ account }: { account: AccountListItem }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [today, setToday] = useState("");
  const [date, setDate] = useState("");
  const [pending, startTransition] = useTransition();
  const supported = isCurrencyCode(account.currency);

  const money =
    isCurrencyCode(account.currency) && value.trim() !== ""
      ? parseMoneyInput(value, account.currency, { allowNegative: false })
      : null;
  const validMoney = money && money.ok ? money.minor : null;
  const isToday = date !== "" && date === today;
  const preview =
    isToday && validMoney !== null
      ? previewValuation({ balanceMinor: account.balanceMinor, reportedMinor: validMoney })
      : null;

  function handleOpenChange(next: boolean) {
    if (next) {
      const t = todayInTimeZone();
      setToday(t);
      setDate(t);
    } else {
      setValue("");
    }
    setOpen(next);
  }

  function confirm() {
    startTransition(async () => {
      const res = await updateAccountValueAction({ accountId: account.id, value, date });
      if (res.ok) {
        toast.success(res.message);
        setOpen(false);
        setValue("");
      } else {
        toast.error(res.message);
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger render={<Button variant="ghost" size="sm" />}>
        <TrendingUp aria-hidden="true" /> Actualizar valor
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Actualizar valor de «{account.name}»</DialogTitle>
          <DialogDescription>
            Ingresa el valor actual de la inversión. La diferencia con el saldo de la app se
            registra como rentabilidad: cuenta en el saldo, pero no en ingresos, gastos ni
            presupuestos.
          </DialogDescription>
        </DialogHeader>

        {supported ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`value-amount-${account.id}`}>Valor actual</Label>
              <Input
                id={`value-amount-${account.id}`}
                inputMode="decimal"
                autoComplete="off"
                placeholder="Ej.: 1.250.000"
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
              {money && !money.ok && <p className="text-xs text-destructive">{money.error}</p>}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`value-date-${account.id}`}>Fecha</Label>
              <Input
                id={`value-date-${account.id}`}
                type="date"
                value={date}
                max={today || undefined}
                onChange={(e) => setDate(e.target.value)}
              />
            </div>
            {preview ? (
              <p className="rounded-md border p-3 text-sm">
                Saldo en la app: {formatMoney(account.balanceMinor, account.currency)} ·
                Rentabilidad a registrar: {formatSignedMoney(preview.diffMinor, account.currency)}
              </p>
            ) : (
              !isToday &&
              date !== "" && (
                <p className="text-xs text-muted-foreground">
                  La diferencia se calcula con el saldo a esa fecha.
                </p>
              )
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Esta cuenta tiene una moneda no soportada para ingresar el valor a mano.
          </p>
        )}

        <DialogFooter>
          <Button
            disabled={!supported || validMoney === null || date === "" || pending}
            onClick={confirm}
          >
            Registrar valor
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
