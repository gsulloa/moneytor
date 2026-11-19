"use client";

import { useState, useTransition } from "react";
import { Scale } from "lucide-react";
import { toast } from "sonner";
import { adjustAccountBalanceAction } from "@/app/actions/accounts";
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
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { AccountListItem } from "@/lib/accounts";
import {
  formatDayMonth,
  previewAdjustment,
  type AdjustPreview,
} from "@/lib/balance-reconciliation";
import { formatMoney, isCurrencyCode, parseMoneyInput } from "@/lib/money";

type Mode = "snapshot" | "manual";

function computePreview(account: AccountListItem, mode: Mode, amount: string): AdjustPreview | null {
  const r = account.reconciliation;
  if (mode === "snapshot") {
    if (!r) return null;
    return previewAdjustment({
      mode: "snapshot",
      initialMinor: account.initialBalanceMinor,
      balanceMinor: account.balanceMinor,
      bankMinor: r.bankMinor,
      appAtAsOfMinor: r.appMinor,
    });
  }
  if (!isCurrencyCode(account.currency) || amount.trim() === "") return null;
  const money = parseMoneyInput(amount, account.currency, { allowNegative: true });
  if (!money.ok) return null;
  return previewAdjustment({
    mode: "manual",
    initialMinor: account.initialBalanceMinor,
    balanceMinor: account.balanceMinor,
    realMinor: money.minor,
  });
}

export function AdjustBalanceDialog({ account }: { account: AccountListItem }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>(account.reconciliation ? "snapshot" : "manual");
  const [amount, setAmount] = useState("");
  const [pending, startTransition] = useTransition();
  const supported = isCurrencyCode(account.currency);
  const preview = computePreview(account, mode, amount);
  const r = account.reconciliation;

  function confirm() {
    startTransition(async () => {
      const res = await adjustAccountBalanceAction(
        mode === "snapshot"
          ? { accountId: account.id, mode }
          : { accountId: account.id, mode, amount },
      );
      if (res.ok) {
        toast.success(res.message);
        setOpen(false);
      } else {
        toast.error(res.message);
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="ghost" size="sm" />}>
        <Scale aria-hidden="true" /> Ajustar saldo
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Ajustar saldo de «{account.name}»</DialogTitle>
          <DialogDescription>
            Recalcula el saldo inicial para que el saldo de la app coincida con el real. Los
            movimientos no cambian.
          </DialogDescription>
        </DialogHeader>

        <ToggleGroup
          aria-label="Origen del saldo real"
          value={[mode]}
          onValueChange={(v) => {
            if (v[0]) setMode(v[0] as Mode);
          }}
          variant="outline"
          size="sm"
          spacing={0}
          className="flex-wrap"
        >
          <ToggleGroupItem value="snapshot" disabled={!r} className="cursor-pointer">
            Saldo del banco
          </ToggleGroupItem>
          <ToggleGroupItem value="manual" disabled={!supported} className="cursor-pointer">
            Ingresar saldo de hoy
          </ToggleGroupItem>
        </ToggleGroup>

        {mode === "snapshot" && r && (
          <p className="text-sm text-muted-foreground">
            Saldo informado: {formatMoney(r.bankMinor, account.currency)} al {formatDayMonth(r.asOf)}.
          </p>
        )}
        {mode === "manual" &&
          (supported ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`adjust-amount-${account.id}`}>Saldo real de hoy</Label>
              <Input
                id={`adjust-amount-${account.id}`}
                inputMode="decimal"
                autoComplete="off"
                placeholder="Ej.: 150.000 o 1.234,56"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
              {amount.trim() !== "" && !preview && (
                <p className="text-xs text-destructive">
                  Monto inválido. Usa el formato 100.000 o 1.234,56.
                </p>
              )}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              Esta cuenta tiene una moneda no soportada para ingresar el saldo a mano.
            </p>
          ))}

        {preview && (
          <div className="flex flex-col gap-2 rounded-md border p-3 text-sm">
            <div className="grid grid-cols-3 gap-2">
              <span />
              <span className="font-medium">Antes</span>
              <span className="font-medium">Después</span>
              <span className="text-muted-foreground">Saldo inicial</span>
              <span className="tabular-nums">
                {formatMoney(preview.oldInitialMinor, account.currency)}
              </span>
              <span className="tabular-nums">
                {formatMoney(preview.newInitialMinor, account.currency)}
              </span>
              <span className="text-muted-foreground">Saldo actual</span>
              <span className="tabular-nums">
                {formatMoney(preview.oldBalanceMinor, account.currency)}
              </span>
              <span className="tabular-nums">
                {formatMoney(preview.newBalanceMinor, account.currency)}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              Los movimientos no cambian; solo cambia el saldo inicial.
            </p>
          </div>
        )}

        <DialogFooter>
          <Button disabled={!preview || pending} onClick={confirm}>
            Confirmar ajuste
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
