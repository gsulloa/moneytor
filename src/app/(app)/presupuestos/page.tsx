import { Suspense } from "react";
import { BudgetsSection } from "@/components/budgets/budgets-section";
import { BudgetsSkeleton } from "@/components/budgets/budgets-skeleton";

export const metadata = { title: "Presupuestos" };

export default function PresupuestosPage({ searchParams }: PageProps<"/presupuestos">) {
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-2xl font-semibold">Presupuestos</h1>
        <p className="text-sm text-muted-foreground">
          Controla cuánto gastas por categoría cada semana o cada mes.
        </p>
      </div>
      <Suspense fallback={<BudgetsSkeleton />}>
        <BudgetsSection searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
