"use client";

import { useSearchParams } from "next/navigation";

export function OAuthErrorNotice() {
  const searchParams = useSearchParams();
  if (!searchParams.get("error")) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      No se pudo completar el inicio de sesión con Google. Intenta de nuevo.
    </p>
  );
}
