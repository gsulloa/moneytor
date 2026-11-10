// Puro (sin server-only): lo comparten la app y los scripts de bank-sync.
// Drizzle envuelve los errores del driver en DrizzleQueryError (el código pg queda en `cause`).
export function pgErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}
export const UNIQUE_VIOLATION = "23505";
export const FOREIGN_KEY_VIOLATION = "23503";
export const INVALID_TEXT_REPRESENTATION = "22P02";
