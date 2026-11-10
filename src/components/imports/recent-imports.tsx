import { UndoImportButton } from "@/components/imports/undo-import-button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { importRowCountLabel } from "@/lib/import";
import { APP_TIME_ZONE } from "@/lib/periods";
import type { RecentImport } from "@/server/imports";

const dateFormat = new Intl.DateTimeFormat("es-CL", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: APP_TIME_ZONE,
});

export function RecentImports({ items }: { items: RecentImport[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Últimas importaciones</CardTitle>
      </CardHeader>
      <CardContent>
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">Todavía no has importado archivos.</p>
        ) : (
          <ul className="flex flex-col divide-y">
            {items.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{item.fileName}</p>
                  <p className="text-xs text-muted-foreground">
                    {dateFormat.format(new Date(item.createdAt))} ·{" "}
                    {importRowCountLabel(item.fileName, item.rowCount)}
                  </p>
                </div>
                <UndoImportButton
                  importId={item.id}
                  fileName={item.fileName}
                  rowCount={item.rowCount}
                />
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
