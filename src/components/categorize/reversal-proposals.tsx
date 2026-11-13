"use client";

import { useOptimistic, useTransition } from "react";
import { toast } from "sonner";
import {
  dismissReversalProposalAction,
  linkRefundsAction,
  unlinkRefundsAction,
} from "@/app/actions/reversals";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatMoney } from "@/lib/money";
import type { ReversalProposal } from "@/lib/reversals";
import { formatTransactionDate } from "@/lib/transactions";

const EMPTY: ReadonlySet<string> = new Set();
const keyOf = (p: ReversalProposal) => `${p.expenseId}|${p.incomeId}`;

export function ReversalProposals({
  proposals,
  total,
}: {
  proposals: ReversalProposal[];
  total: number;
}) {
  const [, startTransition] = useTransition();
  const [hidden, hide] = useOptimistic(EMPTY, (s, key: string) => new Set([...s, key]));
  const visible = proposals.filter((p) => !hidden.has(keyOf(p)));
  if (visible.length === 0) return null;

  function confirm(p: ReversalProposal) {
    startTransition(async () => {
      hide(keyOf(p));
      const r = await linkRefundsAction({ expenseId: p.expenseId, incomeIds: [p.incomeId] });
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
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

  function dismiss(p: ReversalProposal) {
    startTransition(async () => {
      hide(keyOf(p));
      const r = await dismissReversalProposalAction({
        expenseId: p.expenseId,
        incomeId: p.incomeId,
      });
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Posibles reversos ({total})</CardTitle>
        <p className="text-sm text-muted-foreground">
          Gasto y devolución por el mismo monto en la misma cuenta, con la devolución hasta 7 días
          después. Nada se marca sin tu confirmación.
        </p>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <ul className="divide-y">
          {visible.map((p) => (
            <li key={keyOf(p)} className="flex flex-col gap-2 py-2 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1 text-sm">
                <p className="font-medium">
                  {p.accountName} · {formatMoney(p.amountMinor, p.currency)}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  Gasto {formatTransactionDate(p.expenseDate)}
                  {p.expenseNote ? ` · ${p.expenseNote}` : ""}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  Devolución {formatTransactionDate(p.incomeDate)}
                  {p.incomeNote ? ` · ${p.incomeNote}` : ""}
                </p>
              </div>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => confirm(p)}>
                  Marcar como reverso
                </Button>
                <Button size="sm" variant="ghost" onClick={() => dismiss(p)}>
                  Descartar
                </Button>
              </div>
            </li>
          ))}
        </ul>
        {total > proposals.length ? (
          <p className="text-xs text-muted-foreground">
            Mostrando {proposals.length} de {total}. Revisa estas y vuelve a abrir la bandeja para
            ver más.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
