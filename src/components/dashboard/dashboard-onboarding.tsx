import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export function DashboardOnboarding() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Empieza creando una cuenta</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-4 text-sm text-muted-foreground">
        <p>
          Agrega tu banco, tarjeta o efectivo para registrar ingresos y gastos y ver aquí tu
          resumen.
        </p>
        <div className="flex flex-wrap gap-2">
          <Link href="/cuentas" className={buttonVariants()}>
            Crear mi primera cuenta
          </Link>
          <Link href="/categorias" className={buttonVariants({ variant: "outline" })}>
            Revisar categorías
          </Link>
        </div>
      </CardContent>
    </Card>
  );
}
