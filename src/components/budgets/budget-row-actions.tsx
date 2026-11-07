"use client";

import { useState, useTransition } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { deleteBudgetAction } from "@/app/actions/budgets";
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
import { Button } from "@/components/ui/button";
import { BUDGET_PERIOD_LABELS, type BudgetListItem } from "@/lib/budgets";
import { BudgetFormDialog } from "./budget-form-dialog";

export function BudgetRowActions({ budget }: { budget: BudgetListItem }) {
  const [pending, startTransition] = useTransition();
  const [deleteOpen, setDeleteOpen] = useState(false);

  const subject = `${budget.categoryName} (${BUDGET_PERIOD_LABELS[budget.period]}, ${budget.currency})`;

  function remove() {
    startTransition(async () => {
      const r = await deleteBudgetAction(budget.id);
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-1">
      <BudgetFormDialog
        budget={budget}
        trigger={
          <Button variant="ghost" size="sm" aria-label={`Editar presupuesto de ${subject}`}>
            <Pencil aria-hidden="true" /> Editar
          </Button>
        }
      />
      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogTrigger render={
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Eliminar presupuesto de ${subject}`}
            />
          }>
          <Trash2 aria-hidden="true" /> Eliminar
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              ¿Eliminar el presupuesto de «{budget.categoryName}»?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Tus movimientos no se borran. Esta acción no se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={pending}
              onClick={() => {
                remove();
                setDeleteOpen(false);
              }}
            >
              Eliminar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
