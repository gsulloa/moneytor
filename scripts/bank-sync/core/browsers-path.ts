// Ruta estable de los navegadores de Playwright para bank-sync (#126). Puro.
import { join } from "node:path";

/** Relativo al HOME, NO al repo (igual que el perfil de Chrome). */
export const BROWSERS_SUBDIR = ".bank-sync/ms-playwright";
export const BROWSERS_ENV = "PLAYWRIGHT_BROWSERS_PATH";

/** Subconjunto de process.env (los tests pasan objetos literales). */
export type EnvLike = Record<string, string | undefined>;

export function stableBrowsersPath(home: string): string {
  return join(home, ".bank-sync", "ms-playwright");
}

/** El valor de env si es un string no vacío (tras trim); si no, la ruta estable. */
export function resolveBrowsersPath(env: EnvLike, home: string): string {
  const v = env[BROWSERS_ENV];
  return typeof v === "string" && v.trim() !== "" ? v : stableBrowsersPath(home);
}

/** Escribe env.PLAYWRIGHT_BROWSERS_PATH = resolveBrowsersPath(env, home) y lo devuelve. */
export function applyBrowsersPath(env: EnvLike, home: string): string {
  const path = resolveBrowsersPath(env, home);
  env[BROWSERS_ENV] = path;
  return path;
}
