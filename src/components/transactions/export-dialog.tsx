"use client";

import { Download } from "lucide-react";
import { useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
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
import {
  currentMonthToDateRange,
  exportHref,
  parseExportRange,
  previousMonthRange,
} from "@/lib/transactions-export";

export function ExportDialog({ today }: { today: string }) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(() => previousMonthRange(today).start);
  const [to, setTo] = useState(() => previousMonthRange(today).end);
  const result = parseExportRange(from, to);

  function setRange(range: { start: string; end: string }) {
    setFrom(range.start);
    setTo(range.end);
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button variant="outline">
            <Download aria-hidden="true" /> Exportar
          </Button>
        }
      />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Exportar movimientos</DialogTitle>
          <DialogDescription>
            CSV con fecha, cuenta, tipo, monto con signo (gastos en negativo, punto decimal),
            moneda, categoría y nota. Sin conversión de moneda.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setRange(previousMonthRange(today))}
          >
            Mes anterior
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setRange(currentMonthToDateRange(today))}
          >
            Mes en curso
          </Button>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="export-from">Desde</Label>
            <Input
              id="export-from"
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="export-to">Hasta</Label>
            <Input
              id="export-to"
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
        </div>
        {!result.ok ? (
          <p className="text-sm text-destructive" role="alert">
            {result.error}
          </p>
        ) : null}
        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" />}>Cancelar</DialogClose>
          {result.ok ? (
            <a
              href={exportHref(result.range)}
              className={buttonVariants()}
              onClick={() => setOpen(false)}
            >
              <Download aria-hidden="true" /> Descargar CSV
            </a>
          ) : (
            <Button disabled>
              <Download aria-hidden="true" /> Descargar CSV
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
