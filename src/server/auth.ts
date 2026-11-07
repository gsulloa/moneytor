import "server-only";
import { cache } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getAuth } from "./neon-auth";

export const LOGIN_PATH = "/auth/sign-in";

export type CurrentUser = {
  id: string;
  name: string;
  email: string;
};

// Una sola lectura de sesión por request (React cache = memo por request, no cross-user).
const readCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  // Marca el render como dinámico (request time) antes de tocar env/sesión.
  await connection();
  const { data, error } = await getAuth().getSession();
  if (error && error.status !== 401) {
    throw new Error("No se pudo verificar tu sesión. Intenta de nuevo en unos segundos.");
  }
  if (!data?.session || !data.user) return null;
  return { id: data.user.id, name: data.user.name, email: data.user.email };
});

/** Usuario de la sesión o redirect al login. Nunca lee ids del cliente. */
export async function getCurrentUser(): Promise<CurrentUser> {
  const user = await readCurrentUser();
  if (!user) redirect(LOGIN_PATH);
  return user;
}

/** userId de la sesión (fuente única para src/server/*) o redirect al login. */
export async function requireUser(): Promise<string> {
  return (await getCurrentUser()).id;
}
