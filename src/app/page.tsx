import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export default function Home() {
  return (
    <main className="flex flex-1 items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="text-2xl">moneytor</CardTitle>
          <CardDescription>
            Controla tus ingresos, gastos, cuentas y presupuestos en un solo
            lugar.
          </CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          Registra movimientos, transfiere entre cuentas y revisa cuánto llevas
          gastado de tu presupuesto semanal o mensual.
        </CardContent>
        <CardFooter>
          <Button className="w-full" disabled>
            Iniciar sesión con Google (próximamente)
          </Button>
        </CardFooter>
      </Card>
    </main>
  );
}
