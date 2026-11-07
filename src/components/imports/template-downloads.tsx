"use client";

import { FileSpreadsheet, FileText } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { TEMPLATE_FILE_BASENAME, buildTemplateCsv, buildTemplateSheets } from "@/lib/import-template";

export function TemplateDownloads() {
  const [busy, setBusy] = useState(false);

  async function downloadXlsx() {
    setBusy(true);
    try {
      // write-excel-file se descarga solo al pulsar el botón.
      const { default: writeXlsxFile } = await import("write-excel-file/browser");
      await writeXlsxFile(buildTemplateSheets()).toFile(`${TEMPLATE_FILE_BASENAME}.xlsx`);
    } catch (err) {
      console.error(err);
      toast.error("No pudimos generar la plantilla.");
    } finally {
      setBusy(false);
    }
  }

  function downloadCsv() {
    try {
      const blob = new Blob([buildTemplateCsv()], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${TEMPLATE_FILE_BASENAME}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error(err);
      toast.error("No pudimos generar la plantilla.");
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Plantilla</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm text-muted-foreground">
        <p>
          Descarga la plantilla con las columnas, ejemplos e instrucciones. Las cuentas deben existir
          antes de importar.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={busy} onClick={downloadXlsx}>
            <FileSpreadsheet aria-hidden="true" /> Plantilla Excel (.xlsx)
          </Button>
          <Button variant="outline" size="sm" onClick={downloadCsv}>
            <FileText aria-hidden="true" /> Plantilla CSV
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
