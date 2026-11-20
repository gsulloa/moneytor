"use client";

import { TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { previewBankImportAction } from "@/app/actions/bank-imports";
import { confirmImportAction, findImportDuplicatesAction } from "@/app/actions/imports";
import { applyNormalizedCategorySuggestions } from "@/lib/category-suggestions";
import { BankImportFlow } from "@/components/imports/bank-import-flow";
import { ImportPreviewTable } from "@/components/imports/import-preview-table";
import { readImportFile } from "@/components/imports/read-import-file";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  detectBankFormat,
  toBankSheetPayload,
  type BankSheetPayload,
} from "@/lib/bank-formats";
import type { BankFormatDetection } from "@/lib/bank-formats/types";
import type { BankImportPreview } from "@/lib/bank-import";
import {
  DEFAULT_IMPORT_OPTIONS,
  IMPORT_ACCEPT,
  IMPORT_TOO_BIG_MESSAGE,
  isImportRequestTooBig,
  buildImportPreview,
  normalizeRawRow,
  parseImportMatrix,
  type ImportAccountRef,
  type ImportCategoryRef,
  type ImportOptions,
  type NormalizedRow,
} from "@/lib/import";
import { todayInTimeZone } from "@/lib/periods";
import type { BankFormatId } from "@/lib/transaction-source";

type Step = "upload" | "preview" | "bank" | "done";
const STEPS: { id: Step; label: string }[] = [
  { id: "upload", label: "1. Subir" },
  { id: "preview", label: "2. Revisar" },
  { id: "done", label: "3. Resultado" },
];

type BankState = {
  fileName: string;
  formatId: BankFormatId;
  formatLabel: string;
  detection: BankFormatDetection;
  sheet: BankSheetPayload;
  preview: BankImportPreview;
};

export function ImportWizard({
  accounts,
  categories,
}: {
  accounts: ImportAccountRef[];
  categories: ImportCategoryRef[];
}) {
  const [pending, startTransition] = useTransition();
  const [step, setStep] = useState<Step>("upload");
  const [fileKey, setFileKey] = useState(0);
  const [fileName, setFileName] = useState("");
  const [fileErrors, setFileErrors] = useState<string[]>([]);
  const [ignoredColumns, setIgnoredColumns] = useState<string[]>([]);
  const [normalized, setNormalized] = useState<NormalizedRow[]>([]);
  const [today, setToday] = useState("");
  const [dbDuplicateLines, setDbDuplicateLines] = useState<Set<number>>(new Set());
  const [serverErrors, setServerErrors] = useState<Map<number, string[]>>(new Map());
  const [options, setOptions] = useState<ImportOptions>(DEFAULT_IMPORT_OPTIONS);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [resultMessage, setResultMessage] = useState("");
  const [bank, setBank] = useState<BankState | null>(null);

  const preview = useMemo(
    () =>
      step === "upload"
        ? null
        : buildImportPreview(
            normalized,
            { accounts, categories, today },
            options,
            dbDuplicateLines,
            serverErrors,
          ),
    [step, normalized, accounts, categories, today, options, dbDuplicateLines, serverErrors],
  );

  function reset() {
    setStep("upload");
    setFileKey((k) => k + 1);
    setFileName("");
    setFileErrors([]);
    setIgnoredColumns([]);
    setNormalized([]);
    setDbDuplicateLines(new Set());
    setServerErrors(new Map());
    setOptions(DEFAULT_IMPORT_OPTIONS);
    setOnlyErrors(false);
    setSubmitError(null);
    setResultMessage("");
    setBank(null);
  }

  function onFileChange(file: File | undefined) {
    if (!file) return;
    setFileErrors([]);
    startTransition(async () => {
      const read = await readImportFile(file);
      if (!read.ok) {
        setFileErrors([read.error]);
        return;
      }
      const found = detectBankFormat(read.sheets);
      if (found) {
        const sheet = toBankSheetPayload(found.sheet);
        const request = {
          formatId: found.format.id,
          fileName: file.name,
          sheet,
          accountId: null,
        };
        if (isImportRequestTooBig(request)) {
          setFileErrors([IMPORT_TOO_BIG_MESSAGE]);
          return;
        }
        try {
          const res = await previewBankImportAction(request);
          if (!res.ok) {
            setFileErrors([res.message]);
            return;
          }
          setBank({
            fileName: file.name,
            formatId: found.format.id,
            formatLabel: found.format.label,
            detection: found.detection,
            sheet,
            preview: res.preview,
          });
          setStep("bank");
        } catch {
          setFileErrors(["No pudimos revisar el archivo. Intenta de nuevo."]);
        }
        return;
      }
      const parsed = parseImportMatrix(read.sheets[0]?.rows ?? []);
      if (parsed.fileErrors.length > 0) {
        setFileErrors(parsed.fileErrors);
        return;
      }
      let rows = parsed.rows.map((r) => normalizeRawRow(r, accounts));
      let duplicates = new Set<number>();
      const payloads = rows.flatMap((r) => (r.payload ? [r.payload] : []));
      if (payloads.length > 0 && !isImportRequestTooBig({ rows: payloads })) {
        try {
          const res = await findImportDuplicatesAction({ rows: payloads });
          if (res.ok) {
            duplicates = new Set(res.duplicateLines);
            rows = applyNormalizedCategorySuggestions(rows, res.suggestedCategories);
          }
          else toast.error(res.message);
        } catch {
          toast.error("No pudimos revisar duplicados. Intenta de nuevo.");
        }
      }
      setFileName(file.name);
      setIgnoredColumns(parsed.ignoredColumns);
      setNormalized(rows);
      setToday(todayInTimeZone());
      setDbDuplicateLines(duplicates);
      setServerErrors(new Map());
      setOptions(DEFAULT_IMPORT_OPTIONS);
      setOnlyErrors(false);
      setSubmitError(null);
      setStep("preview");
    });
  }

  function confirm() {
    if (!preview) return;
    const request = {
      fileName,
      ...options,
      rows: preview.rows.flatMap((r) => (r.willImport && r.payload ? [r.payload] : [])),
    };
    if (isImportRequestTooBig(request)) {
      setSubmitError(IMPORT_TOO_BIG_MESSAGE);
      return;
    }
    setSubmitError(null);
    startTransition(async () => {
      try {
        const res = await confirmImportAction(request);
        if (res.ok) {
          setResultMessage(res.message);
          setStep("done");
          toast.success(res.message);
          return;
        }
        if (res.rowErrors) {
          setServerErrors(new Map(res.rowErrors.map((e) => [e.line, e.messages])));
        }
        setSubmitError(res.message);
      } catch {
        setSubmitError("No pudimos importar el archivo. No se guardó ningún movimiento. Intenta de nuevo.");
      }
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Importar archivo</CardTitle>
        <ol className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
          {STEPS.map((s) => (
            <li
              key={s.id}
              aria-current={s.id === (step === "bank" ? "preview" : step) ? "step" : undefined}
              className={
                s.id === (step === "bank" ? "preview" : step) ? "font-semibold text-foreground" : undefined
              }
            >
              {s.label}
            </li>
          ))}
        </ol>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {step === "upload" ? (
          <div className="flex flex-col gap-2">
            <Input
              key={fileKey}
              type="file"
              accept={IMPORT_ACCEPT}
              disabled={pending}
              aria-label="Archivo a importar"
              onChange={(e) => onFileChange(e.target.files?.[0])}
            />
            <p className="text-xs text-muted-foreground">
              Máximo 2 MB y 1.000 filas. Usa la plantilla para el formato de columnas, o sube la exportación «Movimientos» de Santander España (.xls).
            </p>
            {pending ? <p className="text-sm text-muted-foreground">Leyendo archivo…</p> : null}
            {fileErrors.length > 0 ? (
              <ul role="alert" className="list-disc pl-5 text-sm text-destructive">
                {fileErrors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        {step === "preview" && preview ? (
          <>
            <p className="text-sm text-muted-foreground">
              Archivo: <span className="font-medium text-foreground">{fileName}</span>
            </p>
            {ignoredColumns.length > 0 ? (
              <p
                role="status"
                className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-500"
              >
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>Estas columnas no se importarán: {ignoredColumns.join(", ")}.</span>
              </p>
            ) : null}
            <div className="flex flex-col gap-2">
              <Label>
                <Checkbox
                  checked={options.createMissingCategories}
                  onCheckedChange={(v) => setOptions((o) => ({ ...o, createMissingCategories: v === true }))}
                />
                Crear categorías faltantes
              </Label>
              <Label>
                <Checkbox
                  checked={options.skipDuplicates}
                  onCheckedChange={(v) => setOptions((o) => ({ ...o, skipDuplicates: v === true }))}
                />
                Omitir posibles duplicados
              </Label>
            </div>
            <ImportPreviewTable
              preview={preview}
              onlyErrors={onlyErrors}
              onToggleOnlyErrors={() => setOnlyErrors((v) => !v)}
            />
            {submitError ? (
              <p role="alert" className="text-sm text-destructive">
                {submitError}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={pending} onClick={reset}>
                Elegir otro archivo
              </Button>
              <Button disabled={pending || preview.counts.toImport === 0} onClick={confirm}>
                {pending
                  ? "Importando…"
                  : `Importar ${preview.counts.toImport} ${preview.counts.toImport === 1 ? "movimiento" : "movimientos"}`}
              </Button>
            </div>
          </>
        ) : null}

        {step === "bank" && bank ? (
          <BankImportFlow
            fileName={bank.fileName}
            formatId={bank.formatId}
            formatLabel={bank.formatLabel}
            detection={bank.detection}
            sheet={bank.sheet}
            initialPreview={bank.preview}
            accounts={accounts}
            categories={categories}
            onReset={reset}
            onDone={(msg) => {
              setResultMessage(msg);
              setStep("done");
              toast.success(msg);
            }}
          />
        ) : null}

        {step === "done" ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm" role="status">
              {resultMessage}
            </p>
            <div className="flex flex-wrap gap-2">
              <Link href="/movimientos" className={buttonVariants({ variant: "outline" })}>
                Ver movimientos
              </Link>
              <Button onClick={reset}>Importar otro archivo</Button>
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
