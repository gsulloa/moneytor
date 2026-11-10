"use client";

import { Landmark, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { confirmBankImportAction, previewBankImportAction } from "@/app/actions/bank-imports";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { BankSheetPayload } from "@/lib/bank-formats";
import type { BankFormatDetection } from "@/lib/bank-formats/types";
import {
  BANK_PREVIEW_ACTIONS,
  BANK_PREVIEW_ACTION_LABELS,
  type BankImportPreview,
  type BankPreviewAction,
} from "@/lib/bank-import";
import {
  IMPORT_TOO_BIG_MESSAGE,
  formatIsoDmy,
  isImportRequestTooBig,
  type ImportAccountRef,
  type ImportCategoryRef,
} from "@/lib/import";
import { formatMoney, formatSignedMoney } from "@/lib/money";
import type { BankFormatId } from "@/lib/transaction-source";

const IMPORT_FAILED =
  "No pudimos importar el archivo. No se guardó ningún movimiento. Intenta de nuevo.";

export function BankImportFlow({
  fileName,
  formatId,
  formatLabel,
  detection,
  sheet,
  initialPreview,
  accounts,
  categories,
  onReset,
  onDone,
}: {
  fileName: string;
  formatId: BankFormatId;
  formatLabel: string;
  detection: BankFormatDetection;
  sheet: BankSheetPayload;
  initialPreview: BankImportPreview;
  accounts: ImportAccountRef[];
  categories: ImportCategoryRef[];
  onReset: () => void;
  onDone: (message: string) => void;
}) {
  const [preview, setPreview] = useState(initialPreview);
  const [accountId, setAccountId] = useState(initialPreview.accountId ?? "");
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<BankPreviewAction | "all">("all");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const currency = detection.currency;
  const compatible = accounts.filter((a) => !a.archived && a.currency === currency);
  const { writes, counts } = preview;
  const totalWrites = writes.creates + writes.links + writes.conversions;

  function onAccountChange(next: string) {
    setAccountId(next);
    setError(null);
    startTransition(async () => {
      try {
        const res = await previewBankImportAction({
          formatId,
          fileName,
          sheet,
          accountId: next === "" ? null : next,
        });
        if (res.ok) {
          setPreview(res.preview);
          setOverrides({});
          setFilter("all");
        } else {
          setError(res.message);
        }
      } catch {
        setError("No pudimos revisar el archivo. Intenta de nuevo.");
      }
    });
  }

  function confirm() {
    const request = {
      formatId,
      fileName,
      sheet,
      accountId,
      categoryOverrides: Object.entries(overrides).map(([externalId, categoryId]) => ({
        externalId,
        categoryId,
      })),
    };
    if (isImportRequestTooBig(request)) {
      setError(IMPORT_TOO_BIG_MESSAGE);
      return;
    }
    setError(null);
    startTransition(async () => {
      try {
        const res = await confirmBankImportAction(request);
        if (res.ok) onDone(res.message);
        else setError(res.message);
      } catch {
        setError(IMPORT_FAILED);
      }
    });
  }

  const confirmParts = [
    writes.creates > 0 ? `${writes.creates} nuevos` : null,
    writes.links > 0 ? `${writes.links} enlaces` : null,
    writes.conversions > 0 ? `${writes.conversions} transferencias` : null,
  ].filter((p): p is string => p !== null);

  const rows = filter === "all" ? preview.rows : preview.rows.filter((r) => r.action === filter);

  return (
    <div className="flex flex-col gap-4">
      <p role="status" className="flex items-start gap-2 text-sm">
        <Landmark className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>
          {`Detectamos una exportación de ${formatLabel} (cuenta ··${detection.ibanLast4}).`}
        </span>
      </p>
      <p className="text-sm text-muted-foreground">
        Archivo: <span className="font-medium text-foreground">{fileName}</span>
      </p>

      {compatible.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No tienes cuentas activas en {currency}.{" "}
          <Link href="/cuentas" className="underline">
            Crea una en Cuentas.
          </Link>
        </p>
      ) : (
        <div className="flex flex-col gap-1">
          <Label htmlFor="bank-import-account">Cuenta de destino</Label>
          <NativeSelect
            id="bank-import-account"
            value={accountId}
            disabled={pending}
            onChange={(e) => onAccountChange(e.target.value)}
          >
            <NativeSelectOption value="">Elige una cuenta…</NativeSelectOption>
            {compatible.map((a) => (
              <NativeSelectOption key={a.id} value={a.id}>
                {a.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          {preview.accountVia === "enlace" ? (
            <p className="text-xs text-muted-foreground">Sugerida porque la enlazaste antes.</p>
          ) : preview.accountVia === "nombre" ? (
            <p className="text-xs text-muted-foreground">Sugerida por el nombre.</p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            Guardaremos esta elección para la próxima vez.
          </p>
        </div>
      )}

      {preview.warnings.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm text-amber-700 dark:text-amber-500">
          {preview.warnings.map((w) => (
            <li key={w} className="flex items-start gap-2">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{w}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {compatible.length > 0 && preview.accountId === null ? (
        <p className="text-sm text-muted-foreground">
          Elige la cuenta de moneytor para ver la vista previa.
        </p>
      ) : null}

      {compatible.length > 0 && preview.accountId !== null ? (
        <>
          <div className="flex flex-wrap gap-2">
            <Badge variant="outline">{counts.create} nuevos</Badge>
            <Badge variant="outline">{counts.existing} ya existen</Badge>
            <Badge variant="outline">
              {counts.link} enlazan
              {counts.adopted > 0 ? ` (incluye ${counts.adopted} ya guardados por Wise)` : ""}
            </Badge>
            <Badge variant="outline">{counts.transfer} transferencias</Badge>
            <Badge variant="outline">{counts.review} a revisar</Badge>
          </div>

          <ToggleGroup
            aria-label="Filtrar por acción"
            value={[filter]}
            onValueChange={(v) => {
              if (v[0]) setFilter(v[0] as BankPreviewAction | "all");
            }}
            variant="outline"
            size="sm"
            spacing={0}
            className="flex-wrap"
          >
            <ToggleGroupItem value="all" className="cursor-pointer">
              Todos ({preview.rows.length})
            </ToggleGroupItem>
            {BANK_PREVIEW_ACTIONS.map((a) => (
              <ToggleGroupItem key={a} value={a} className="cursor-pointer">
                {BANK_PREVIEW_ACTION_LABELS[a]} ({counts[a]})
              </ToggleGroupItem>
            ))}
          </ToggleGroup>

          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Fila</TableHead>
                  <TableHead>Fecha</TableHead>
                  <TableHead>Concepto</TableHead>
                  <TableHead className="text-right">Importe</TableHead>
                  <TableHead className="text-right">Saldo</TableHead>
                  <TableHead>Acción</TableHead>
                  <TableHead>Categoría</TableHead>
                  <TableHead>Motivo</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="text-center text-muted-foreground">
                      No hay filas con este filtro.
                    </TableCell>
                  </TableRow>
                ) : (
                  rows.map((r) => (
                    <TableRow key={r.externalId}>
                      <TableCell className="tabular-nums">{r.line}</TableCell>
                      <TableCell className="whitespace-nowrap">{formatIsoDmy(r.date)}</TableCell>
                      <TableCell>
                        <span className="block max-w-56 truncate" title={r.description}>
                          {r.description}
                        </span>
                      </TableCell>
                      <TableCell className="text-right whitespace-nowrap tabular-nums">
                        {formatSignedMoney(
                          r.direction === "out" ? -r.amountMinor : r.amountMinor,
                          currency,
                        )}
                      </TableCell>
                      <TableCell className="text-right whitespace-nowrap tabular-nums">
                        {r.balanceMinor === null ? "—" : formatMoney(r.balanceMinor, currency)}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            r.action === "existing"
                              ? "secondary"
                              : r.action === "review"
                                ? "destructive"
                                : "outline"
                          }
                        >
                          {BANK_PREVIEW_ACTION_LABELS[r.action]}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {r.action === "create" && r.category && r.type ? (
                          <NativeSelect
                            size="sm"
                            aria-label={`Categoría de la fila ${r.line}`}
                            value={overrides[r.externalId] ?? ""}
                            disabled={pending}
                            onChange={(e) => {
                              const value = e.target.value;
                              setOverrides((o) => {
                                const next = { ...o };
                                if (value === "") delete next[r.externalId];
                                else next[r.externalId] = value;
                                return next;
                              });
                            }}
                          >
                            <NativeSelectOption value="">
                              {`${r.category.name} (sugerida)`}
                            </NativeSelectOption>
                            {categories
                              .filter((c) => !c.archived && c.kind === r.type)
                              .sort((a, b) => a.name.localeCompare(b.name, "es"))
                              .map((c) => (
                                <NativeSelectOption key={c.id} value={c.id}>
                                  {c.name}
                                </NativeSelectOption>
                              ))}
                          </NativeSelect>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="min-w-56 text-xs whitespace-normal">{r.reason}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={pending} onClick={onReset}>
          Elegir otro archivo
        </Button>
        <Button disabled={pending || accountId === "" || totalWrites === 0} onClick={confirm}>
          {pending
            ? "Procesando…"
            : totalWrites === 0
              ? "Nada nuevo que importar"
              : `Importar (${confirmParts.join(", ")})`}
        </Button>
      </div>
    </div>
  );
}
