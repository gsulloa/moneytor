import { Card, CardContent } from "@/components/ui/card";

export const metadata = { title: "Presupuestos" };

export default function PresupuestosPage() {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">Presupuestos</h1>
      <Card>
        <CardContent className="text-sm text-muted-foreground">
          Aquí definirás presupuestos semanales o mensuales por categoría. Esta sección estará
          disponible pronto.
        </CardContent>
      </Card>
    </div>
  );
}
