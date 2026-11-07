import { Card, CardContent } from "@/components/ui/card";

export const metadata = { title: "Cuentas" };

export default function CuentasPage() {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">Cuentas</h1>
      <Card>
        <CardContent className="text-sm text-muted-foreground">
          Aquí administrarás tus cuentas: banco, tarjeta, efectivo y más. Esta sección estará
          disponible pronto.
        </CardContent>
      </Card>
    </div>
  );
}
