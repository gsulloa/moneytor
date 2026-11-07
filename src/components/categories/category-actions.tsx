"use client";

import { Archive, ArchiveRestore, Pencil, Trash2 } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import {
  deleteCategoryAction,
  setCategoryArchivedAction,
} from "@/app/actions/categories";
import { CategoryFormDialog } from "@/components/categories/category-form-dialog";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { CategoryRow } from "@/server/categories";

export function CategoryActions({ category }: { category: CategoryRow }) {
  const [isPending, startTransition] = useTransition();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const isArchived = category.archivedAt !== null;

  function toggleArchived() {
    startTransition(async () => {
      const r = await setCategoryArchivedAction(category.id, !isArchived);
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    });
  }

  function confirmDelete() {
    startTransition(async () => {
      const r = await deleteCategoryAction(category.id);
      setConfirmOpen(false);
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    });
  }

  return (
    <div className="flex items-center gap-1">
      <CategoryFormDialog
        category={category}
        trigger={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Editar ${category.name}`}
            disabled={isPending}
          >
            <Pencil />
          </Button>
        }
      />
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`${isArchived ? "Restaurar" : "Archivar"} ${category.name}`}
        disabled={isPending}
        onClick={toggleArchived}
      >
        {isArchived ? <ArchiveRestore /> : <Archive />}
      </Button>
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Eliminar ${category.name}`}
              disabled={isPending}
            >
              <Trash2 />
            </Button>
          }
        />
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{`¿Eliminar "${category.name}"?`}</AlertDialogTitle>
            <AlertDialogDescription>
              Si la categoría tiene movimientos o presupuestos, la archivaremos en lugar de
              eliminarla. Esta acción no se puede deshacer si se elimina.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={isPending}
              onClick={confirmDelete}
            >
              Eliminar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
