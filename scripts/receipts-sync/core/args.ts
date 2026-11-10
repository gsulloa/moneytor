// Parseo puro de argv de receipts-sync, rango de fechas y ayuda. Sin efectos.
import { parseArgs } from "node:util";
import { z } from "zod";
import { addDays, rangeDays } from "../../../src/lib/periods.ts";
import { RECEIPT_FORMATS } from "../../../src/lib/receipt-formats/index.ts";
import type { ReceiptMerchantId } from "../../../src/lib/receipt-formats/index.ts";
import { isValidIsoDate } from "../../../src/lib/transactions.ts";
import { BankSyncError } from "../../bank-sync/core/errors.ts";

export const RECEIPTS_OPTIONS = {
  email: { type: "string" },
  since: { type: "string" },
  until: { type: "string" },
  commit: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;
export const MAX_RANGE_DAYS = 366;
export const DEFAULT_LOOKBACK_DAYS = 30;
export const SINCE_OVERLAP_DAYS = 7;

export type ReceiptsCli =
  | { kind: "help" }
  | { kind: "auth" }
  | { kind: "run"; merchant: ReceiptMerchantId; email: string; since: string | null; until: string; commit: boolean };

function usage(msg: string): BankSyncError {
  return new BankSyncError("usage", msg);
}

export function parseCli(argv: string[], today: string): ReceiptsCli {
  if (argv.includes("--help") || argv.includes("-h")) return { kind: "help" };
  if (argv.length === 0) {
    throw usage("Indica un comando: pnpm receipts-sync <auth|mercadona> …");
  }
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: RECEIPTS_OPTIONS, allowPositionals: true, strict: true });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : "Argumentos inválidos.");
  }
  const { values, positionals } = parsed;
  if (positionals.length !== 1) {
    throw usage("Indica exactamente un comando: pnpm receipts-sync <auth|mercadona> …");
  }
  const command = positionals[0];
  if (command === "auth") {
    if (Object.keys(values).length > 0) throw usage("auth no acepta opciones");
    return { kind: "auth" };
  }
  if (!Object.hasOwn(RECEIPT_FORMATS, command)) {
    throw usage(`Comando desconocido: ${command}. Usa auth o mercadona`);
  }
  const merchant = command as ReceiptMerchantId;
  if (values.email === undefined) throw usage("Falta --email (email de tu usuario de moneytor)");
  if (!z.email().safeParse(values.email).success) throw usage("--email no es un email válido");
  for (const name of ["since", "until"] as const) {
    const v = values[name];
    if (v !== undefined && !isValidIsoDate(v)) {
      throw usage(`Fecha inválida en --${name} (usa AAAA-MM-DD)`);
    }
  }
  const until = values.until ?? today;
  if (until > today) throw usage(`--until no puede ser posterior a hoy (${today})`);
  const since = values.since ?? null;
  if (since !== null) {
    if (since > until) throw usage("--since es posterior a --until");
    if (rangeDays({ start: since, end: until }) > MAX_RANGE_DAYS) {
      throw usage(`El rango supera ${MAX_RANGE_DAYS} días`);
    }
  }
  return { kind: "run", merchant, email: values.email, since, until, commit: values.commit === true };
}

export function resolveSince(input: {
  since: string | null;
  until: string;
  latest: string | null;
  today: string;
}): string {
  if (input.since !== null) return input.since;
  let base = input.latest
    ? addDays(input.latest, -SINCE_OVERLAP_DAYS)
    : addDays(input.today, -DEFAULT_LOOKBACK_DAYS);
  if (base > input.until) base = addDays(input.until, -DEFAULT_LOOKBACK_DAYS);
  if (rangeDays({ start: base, end: input.until }) > MAX_RANGE_DAYS) {
    base = addDays(input.until, -(MAX_RANGE_DAYS - 1));
  }
  return base;
}

export function buildHelp(): string {
  return [
    "receipts-sync: tickets de compra desde Gmail (solo lectura)",
    "",
    "Uso:",
    "  pnpm receipts-sync auth",
    "      Autoriza Gmail (una vez) y guarda el refresh token en el Llavero de macOS.",
    "  pnpm receipts-sync mercadona --email <email> [--since AAAA-MM-DD] [--until AAAA-MM-DD]",
    "      Lee los tickets de Mercadona de Gmail y muestra qué se importaría.",
    "  pnpm receipts-sync mercadona --email <email> --commit",
    "      Guarda los tickets nuevos y los enlaza con sus movimientos (una transacción).",
    "  pnpm receipts-sync --help",
    "",
    "Opciones:",
    "  --email <email>     Email de tu usuario de moneytor (obligatorio en mercadona).",
    "  --since AAAA-MM-DD  Inicio del rango. Por defecto: último ticket - 7 días (o hoy - 30 días).",
    "  --until AAAA-MM-DD  Fin del rango (por defecto, hoy).",
    "  --commit            Escribe en la base de datos (sin él, dry-run).",
    "  --help, -h          Muestra esta ayuda.",
    "",
    "Máximo 500 correos por corrida; acota el rango si hace falta.",
    "Sin --commit no se escribe nada en la base de datos.",
    "",
  ].join("\n");
}
