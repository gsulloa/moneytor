import { Card, CardContent } from "@/components/ui/card";

export const metadata = { title: "Categorías" };

export default function CategoriasPage() {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">Categorías</h1>
      <Card>
        <CardContent className="text-sm text-muted-foreground">
          Aquí organizarás tus categorías de ingresos y gastos. Esta sección estará disponible
          pronto.
        </CardContent>
      </Card>
    </div>
  );
}
