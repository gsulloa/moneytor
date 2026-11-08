export type BankSyncErrorCode =
  | "usage"
  | "config"
  | "user_not_found"
  | "auth"
  | "blocked"
  | "second_factor"
  | "captcha"
  | "maintenance"
  | "provider"
  | "conflict"
  | "db";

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
