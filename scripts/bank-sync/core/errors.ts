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
