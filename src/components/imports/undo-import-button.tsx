"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { undoImportAction } from "@/app/actions/imports";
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
import { isReceiptsImport } from "@/lib/import";

export function UndoImportButton({
  importId,
  fileName,
  rowCount,
}: {
  importId: string;
  fileName: string;
  rowCount: number;
}) {
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);

  function confirmUndo() {
    startTransition(async () => {
      const r = await undoImportAction(importId);
      setOpen(false);
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    });
  }

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={<Button variant="ghost" size="sm" disabled={pending} />}>
        Deshacer importación
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>¿Deshacer la importación?</AlertDialogTitle>
          <AlertDialogDescription>
            {isReceiptsImport(fileName)
              ? rowCount === 1
                ? `Se eliminará 1 ticket importado desde «${fileName}» con todas sus líneas. Los movimientos enlazados no se modifican.`
                : `Se eliminarán los ${rowCount} tickets importados desde «${fileName}» con todas sus líneas. Los movimientos enlazados no se modifican.`
              : `Se eliminarán los ${rowCount} movimientos importados desde «${fileName}» (incluidas ambas partes de cada transferencia) y los saldos volverán a su valor anterior. Las categorías creadas por la importación se mantienen.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancelar</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={pending} onClick={confirmUndo}>
            Deshacer
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
