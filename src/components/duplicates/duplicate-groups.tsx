"use client";

import { useOptimistic, useState, useTransition } from "react";
import { toast } from "sonner";
import { dismissDuplicateAction, resolveDuplicateAction } from "@/app/actions/duplicates";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { DuplicateGroup, DuplicateOrigin, DuplicateRowAction } from "@/lib/duplicates";
import { formatMoney } from "@/lib/money";
import { formatTransactionDate } from "@/lib/transactions";

const EMPTY: ReadonlySet<string> = new Set();

const ORIGIN_LABEL: Record<DuplicateOrigin, string> = {
  bank: "Banco",
  import: "Importado",
  manual: "Manual",
};

const ACTION_BADGE: Record<
  DuplicateRowAction,
  { label: string; variant: "secondary" | "destructive" | "outline" }
> = {
  keep: { label: "Se conserva", variant: "secondary" },
  delete: { label: "Se borrará", variant: "destructive" },
  mark: { label: "Se ocultará (duplicado de banco)", variant: "outline" },
};

function GroupCard({
  group,
  pending,
  onResolve,
  onDismiss,
}: {
  group: DuplicateGroup;
  pending: boolean;
  onResolve: (g: DuplicateGroup) => void;
  onDismiss: (g: DuplicateGroup) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {group.accountName} · {group.type === "expense" ? "Gasto" : "Ingreso"} ·{" "}
          {formatMoney(group.amountMinor, group.currency)}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <ul className="divide-y">
          {group.rows.map((r) => {
            const badge = ACTION_BADGE[r.action];
            return (
              <li key={r.id} className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1 text-sm">
                  <p className="truncate">
                    {formatTransactionDate(r.occurredAt)} · {r.note ?? "Sin glosa"}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {r.categoryName ?? "Sin categoría"} · {ORIGIN_LABEL[r.origin]}
                  </p>
                </div>
                <Badge variant={badge.variant}>{badge.label}</Badge>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap gap-2">
          <AlertDialog open={open} onOpenChange={setOpen}>
            <AlertDialogTrigger render={<Button size="sm" disabled={pending} />}>
              Es duplicado
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>¿Confirmar duplicado?</AlertDialogTitle>
                <AlertDialogDescription>
                  Se conserva un movimiento. Los manuales sobrantes se borran y los del banco se
                  ocultan de saldos y totales para que la sincronización no los vuelva a crear. No
                  se puede deshacer desde la app.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancelar</AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  disabled={pending}
                  onClick={() => {
                    setOpen(false);
                    onResolve(group);
                  }}
                >
                  Confirmar
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <Button size="sm" variant="outline" disabled={pending} onClick={() => onDismiss(group)}>
            No es duplicado
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export function DuplicateGroups({ groups, total }: { groups: DuplicateGroup[]; total: number }) {
  const [pending, startTransition] = useTransition();
  const [hidden, hide] = useOptimistic(EMPTY, (s, key: string) => new Set([...s, key]));
  const visible = groups.filter((g) => !hidden.has(g.key));

  function resolve(g: DuplicateGroup) {
    startTransition(async () => {
      hide(g.key);
      const r = await resolveDuplicateAction({ ids: g.ids });
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    });
  }

  function dismiss(g: DuplicateGroup) {
    startTransition(async () => {
      hide(g.key);
      const r = await dismissDuplicateAction({ ids: g.ids });
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        {total} grupo(s)
        {total > groups.length
          ? `. Se muestran los ${groups.length} más recientes; resuélvelos para ver más.`
          : ""}
      </p>
      {visible.map((g) => (
        <GroupCard key={g.key} group={g} pending={pending} onResolve={resolve} onDismiss={dismiss} />
      ))}
    </div>
  );
}
