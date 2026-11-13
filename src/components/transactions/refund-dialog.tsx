"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import {
  getRefundDialogAction,
  linkRefundsAction,
  undoReversalAction,
  unlinkRefundsAction,
} from "@/app/actions/reversals";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { formatMoney } from "@/lib/money";
import { REFUND_MAX_DAYS, type RefundDialogData } from "@/lib/reversals";
import { formatTransactionDate, type TransactionListItem } from "@/lib/transactions";

export function RefundDialog({
  expense,
  trigger,
}: {
  expense: TransactionListItem;
  trigger: React.ReactElement;
}) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<RefundDialogData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, startTransition] = useTransition();

  async function load() {
    const r = await getRefundDialogAction(expense.id);
    if (r.ok) {
      setData(r.data);
      setError(null);
    } else {
      setError(r.message);
    }
  }

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setSelected(new Set());
      setData(null);
      setError(null);
      startTransition(load);
    }
  }

  const currency = data?.expense.currency ?? expense.account.currency;
  const selectedSum = data
    ? data.candidates.filter((c) => selected.has(c.id)).reduce((s, c) => s + c.amountMinor, 0)
    : 0;
  const refunded = data ? data.expense.refundedMinor + selectedSum : 0;
  const net = data ? data.expense.amountMinor - refunded : 0;
  const remaining = data ? data.expense.amountMinor - data.expense.refundedMinor : 0;

  function toggle(id: string, on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function link() {
    if (!data) return;
    const expenseId = data.expense.id;
    startTransition(async () => {
      const r = await linkRefundsAction({ expenseId, incomeIds: [...selected] });
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      setOpen(false);
      toast.success(r.message, {
        action: {
          label: "Deshacer",
          onClick: () =>
            startTransition(async () => {
              const u = await unlinkRefundsAction({ incomeIds: r.incomeIds });
              if (u.ok) toast.success(u.message);
              else toast.error(u.message);
            }),
        },
      });
    });
  }

  function unlinkOne(id: string) {
    startTransition(async () => {
      const u = await unlinkRefundsAction({ incomeIds: [id] });
      if (u.ok) toast.success(u.message);
      else toast.error(u.message);
      await load();
    });
  }

  function undoAll(groupId: string) {
    startTransition(async () => {
      const u = await undoReversalAction(groupId);
      if (u.ok) {
        toast.success(u.message);
        setOpen(false);
      } else {
        toast.error(u.message);
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger render={trigger} />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Vincular devolución</DialogTitle>
          <DialogDescription>
            Elige los ingresos de «{data?.expense.accountName ?? expense.account.name}» que devuelven
            parte o todo este gasto. El gasto cuenta por su neto; las devoluciones no cuentan como
            ingreso. El saldo de la cuenta no cambia.
          </DialogDescription>
        </DialogHeader>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {!data && !error ? <p className="text-sm text-muted-foreground">Cargando…</p> : null}
        {data ? (
          <div className="flex flex-col gap-4">
            <p className={`text-sm font-medium ${net < 0 ? "text-destructive" : ""}`}>
              Gasto {formatMoney(data.expense.amountMinor, currency)} · Devuelto{" "}
              {formatMoney(refunded, currency)} · Neto {formatMoney(net, currency)}
              {net < 0 ? " · La selección supera el gasto." : ""}
            </p>
            {data.linked.length > 0 ? (
              <section className="flex flex-col gap-1">
                <h3 className="text-sm font-medium">Ya vinculadas</h3>
                <ul className="divide-y">
                  {data.linked.map((l) => (
                    <li key={l.id} className="flex items-center gap-2 py-1.5 text-sm">
                      <span className="whitespace-nowrap">{formatTransactionDate(l.occurredAt)}</span>
                      <span className="min-w-0 flex-1 truncate text-muted-foreground">
                        {l.note ?? ""}
                      </span>
                      <span className="whitespace-nowrap tabular-nums">
                        {formatMoney(l.amountMinor, currency)}
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={pending}
                        onClick={() => unlinkOne(l.id)}
                      >
                        Quitar
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            <section className="flex flex-col gap-1">
              <h3 className="text-sm font-medium">Candidatos</h3>
              {data.candidates.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No hay ingresos para vincular: deben ser de «{data.expense.accountName}», con
                  fecha entre {formatTransactionDate(data.expense.occurredAt)} y {REFUND_MAX_DAYS}{" "}
                  días después, sin vincular y por {formatMoney(remaining, currency)} o menos.
                </p>
              ) : (
                <ul className="divide-y">
                  {data.candidates.map((c) => {
                    const checked = selected.has(c.id);
                    const disabled = !checked && net - c.amountMinor < 0;
                    return (
                      <li key={c.id}>
                        <label
                          className={`flex items-center gap-2 py-1.5 text-sm ${disabled ? "opacity-50" : "cursor-pointer"}`}
                        >
                          <Checkbox
                            checked={checked}
                            disabled={disabled || pending}
                            onCheckedChange={(v) => toggle(c.id, v === true)}
                            aria-label={`Seleccionar devolución de ${formatMoney(c.amountMinor, currency)}`}
                          />
                          <span className="whitespace-nowrap">
                            {formatTransactionDate(c.occurredAt)}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-muted-foreground">
                            {c.categoryName ?? "Sin categoría"}
                            {c.note ? ` · ${c.note}` : ""}
                          </span>
                          <span className="whitespace-nowrap tabular-nums">
                            {formatMoney(c.amountMinor, currency)}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>
        ) : null}
        <DialogFooter>
          {data?.expense.groupId ? (
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() => data.expense.groupId && undoAll(data.expense.groupId)}
            >
              Deshacer todo
            </Button>
          ) : null}
          <Button disabled={!data || selected.size === 0 || net < 0 || pending} onClick={link}>
            Vincular ({selected.size})
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
