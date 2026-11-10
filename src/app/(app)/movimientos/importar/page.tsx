import Link from "next/link";
import { Suspense } from "react";
import { ImportSection } from "@/components/imports/import-section";
import { ImportSkeleton } from "@/components/imports/import-skeleton";

export const metadata = { title: "Importar movimientos" };

export default function ImportarPage() {
  return (
    <div className="flex flex-col gap-4">
      <div>
        <Link href="/movimientos" className="text-sm text-muted-foreground hover:underline">
          ← Movimientos
        </Link>
        <h1 className="text-2xl font-semibold">Importar movimientos</h1>
        <p className="text-sm text-muted-foreground">
          Carga ingresos, gastos y transferencias desde Excel (.xlsx o .xls) o CSV, o sube la exportación de movimientos de Santander España.
        </p>
      </div>
      <Suspense fallback={<ImportSkeleton />}>
        <ImportSection />
      </Suspense>
    </div>
  );
}
