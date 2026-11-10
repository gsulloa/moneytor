export type BankSyncErrorCode =
  | "usage"
  | "config"
  | "user_not_found"
  | "auth"
  | "blocked"
  | "second_factor"
  | "captcha"
  | "maintenance"
  | "antibot"
  | "network"
  | "provider"
  | "conflict"
  | "db"
  | "locked"
  | "partial";

/** Código de salida por tipo de error: 0 = ok, 1 = inesperado, 2 = uso. */
export const EXIT_CODES: Readonly<Record<BankSyncErrorCode, number>> = {
  usage: 2,
  config: 3,
  user_not_found: 4,
  auth: 10,
  blocked: 11,
  second_factor: 12,
  captcha: 13,
  maintenance: 14,
  antibot: 15,
  network: 16,
  provider: 20,
  conflict: 21,
  db: 22,
  locked: 23,
  partial: 24, // corrida terminada, pero una cuenta enlazada no apareció en el banco
};
export const EXIT_UNEXPECTED = 1;
export const EXIT_INTERRUPTED = 130; // Ctrl-C en prompt.ts

export class BankSyncError extends Error {
  readonly code: BankSyncErrorCode;
  constructor(code: BankSyncErrorCode, message: string) {
    super(message);
    this.name = "BankSyncError";
    this.code = code;
  }
}

const reported = new WeakSet<object>();

/** Marca un error como ya mostrado al usuario (para que cli.ts no lo repita). */
export function markReported(e: unknown): void {
  if (e !== null && typeof e === "object") reported.add(e);
}

export function wasReported(e: unknown): boolean {
  return e !== null && typeof e === "object" && reported.has(e);
}

export function exitCodeFor(e: unknown): number {
  return e instanceof BankSyncError ? EXIT_CODES[e.code] : EXIT_UNEXPECTED;
}

export function codeForExitCode(
  n: number | null,
): BankSyncErrorCode | "ok" | "unexpected" | "interrupted" {
  if (n === 0) return "ok";
  if (n === EXIT_INTERRUPTED) return "interrupted";
  if (n === null) return "unexpected";
  for (const [code, value] of Object.entries(EXIT_CODES)) {
    if (value === n) return code as BankSyncErrorCode;
  }
  return "unexpected";
}
