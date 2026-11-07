import { Suspense } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { requireUser } from "@/server/auth";

export const metadata = { title: "Dashboard" };

// TODO(MT-9): quitar al implementar el dashboard real.
async function SessionCheck() {
  const userId = await requireUser();
  return (
    <p className="text-xs text-muted-foreground">
      ID de usuario (verificación temporal): <code>{userId}</code>
    </p>
  );
}

export default function DashboardPage() {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">Dashboard</h1>
      <Card>
        <CardContent className="text-sm text-muted-foreground">
          Pronto verás aquí el resumen de tus cuentas y presupuestos.
        </CardContent>
      </Card>
      <Suspense
        fallback={<p className="text-xs text-muted-foreground">Verificando sesión…</p>}
      >
        <SessionCheck />
      </Suspense>
    </div>
  );
}
