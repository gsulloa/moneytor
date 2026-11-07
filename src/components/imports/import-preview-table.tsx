"use client";

import { CircleCheck, CircleX, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ImportPreview } from "@/lib/import";

const STATUS = {
  valid: { Icon: CircleCheck, className: "text-emerald-600", label: "Válida" },
  warning: { Icon: TriangleAlert, className: "text-amber-600", label: "Con advertencia" },
  error: { Icon: CircleX, className: "text-destructive", label: "Con error" },
} as const;

export function ImportPreviewTable({
  preview,
  onlyErrors,
  onToggleOnlyErrors,
}: {
  preview: ImportPreview;
  onlyErrors: boolean;
  onToggleOnlyErrors: () => void;
}) {
  const { counts } = preview;
  const rows = onlyErrors ? preview.rows.filter((r) => r.status === "error") : preview.rows;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className="inline-flex items-center gap-1">
            <CircleCheck className="size-4 text-emerald-600" aria-hidden="true" />
            {counts.valid} válidas
          </span>
          <span className="inline-flex items-center gap-1">
            <TriangleAlert className="size-4 text-amber-600" aria-hidden="true" />
            {counts.warning} con advertencia
          </span>
          <span className="inline-flex items-center gap-1">
            <CircleX className="size-4 text-destructive" aria-hidden="true" />
            {counts.error} con error
          </span>
        </p>
        <Button variant="outline" size="sm" onClick={onToggleOnlyErrors} aria-pressed={onlyErrors}>
          {onlyErrors ? "Ver todas" : "Ver solo errores"}
        </Button>
      </div>
      <div className="overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Fila</TableHead>
              <TableHead>Estado</TableHead>
              <TableHead>Fecha</TableHead>
              <TableHead>Tipo</TableHead>
              <TableHead>Cuenta(s)</TableHead>
              <TableHead>Categoría</TableHead>
              <TableHead className="text-right">Monto</TableHead>
              <TableHead>Nota</TableHead>
              <TableHead>Validación</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={9} className="text-center text-muted-foreground">
                  No hay filas con error.
                </TableCell>
              </TableRow>
            ) : (
              rows.map((r) => {
                const { Icon, className, label } = STATUS[r.status];
                const d = r.display;
                return (
                  <TableRow key={r.line} className={r.status === "error" ? "bg-destructive/5" : undefined}>
                    <TableCell className="tabular-nums">{r.line}</TableCell>
                    <TableCell>
                      <Icon className={`size-4 ${className}`} aria-hidden="true" />
                      <span className="sr-only">{label}</span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{d.date}</TableCell>
                    <TableCell>{d.type}</TableCell>
                    <TableCell>{d.toAccount ? `${d.account} → ${d.toAccount}` : d.account}</TableCell>
                    <TableCell>{d.category}</TableCell>
                    <TableCell className="text-right whitespace-nowrap tabular-nums">{d.amount}</TableCell>
                    <TableCell>
                      {d.note ? (
                        <span className="block max-w-48 truncate" title={d.note}>
                          {d.note}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="min-w-56 whitespace-normal">
                      {r.messages.length > 0 ? (
                        <ul className="list-disc pl-4 text-xs">
                          {r.messages.map((m) => (
                            <li key={m}>{m}</li>
                          ))}
                        </ul>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
