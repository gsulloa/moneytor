import { Card, CardContent } from "@/components/ui/card";

export const metadata = { title: "Movimientos" };

export default function MovimientosPage() {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">Movimientos</h1>
      <Card>
        <CardContent className="text-sm text-muted-foreground">
          Aquí registrarás tus ingresos y gastos. Esta sección estará disponible pronto.
        </CardContent>
      </Card>
    </div>
  );
}
