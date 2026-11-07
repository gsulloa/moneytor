import { Plus } from "lucide-react";
import { Suspense } from "react";
import { CategoriesSection } from "@/components/categories/categories-section";
import { CategoriesSkeleton } from "@/components/categories/categories-skeleton";
import { CategoryFormDialog } from "@/components/categories/category-form-dialog";
import { Button } from "@/components/ui/button";

export const metadata = { title: "Categorías" };

export default function CategoriasPage() {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Categorías</h1>
          <p className="text-sm text-muted-foreground">Organiza tus ingresos y gastos.</p>
        </div>
        <CategoryFormDialog
          trigger={
            <Button>
              <Plus /> Nueva categoría
            </Button>
          }
        />
      </div>
      <Suspense fallback={<CategoriesSkeleton />}>
        <CategoriesSection />
      </Suspense>
    </div>
  );
}
