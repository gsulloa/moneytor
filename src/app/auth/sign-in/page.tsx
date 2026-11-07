import { Suspense } from "react";
import { GoogleSignInButton } from "@/components/auth/google-sign-in-button";
import { OAuthErrorNotice } from "@/components/auth/oauth-error-notice";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export const metadata = { title: "Iniciar sesión" };

export default function SignInPage() {
  return (
    <main className="flex flex-1 items-center justify-center p-6">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>moneytor</CardTitle>
          <CardDescription>
            Inicia sesión para controlar tus ingresos, gastos, cuentas y presupuestos.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Suspense fallback={null}>
            <OAuthErrorNotice />
          </Suspense>
          <GoogleSignInButton />
        </CardContent>
        <CardFooter>
          <p className="text-xs text-muted-foreground">
            Solo usamos tu cuenta de Google para identificarte. Cada usuario ve únicamente sus
            datos.
          </p>
        </CardFooter>
      </Card>
    </main>
  );
}
