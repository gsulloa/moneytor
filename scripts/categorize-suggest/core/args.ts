// Argumentos de `pnpm categorize-suggest`. Puro (salvo node:util).
import { parseArgs } from "node:util";
import { z } from "zod";
import { BankSyncError } from "../../bank-sync/core/errors.ts";
import { MAX_ITEMS } from "./prompt.ts";

export type SuggestCli =
  | { kind: "help" }
  | { kind: "run"; email: string; commit: boolean; limit: number; redo: boolean };

export function parseSuggestCli(argv: string[]): SuggestCli {
  let values: {
    email?: string;
    commit?: boolean;
    redo?: boolean;
    help?: boolean;
    limit?: string;
  };
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        email: { type: "string" },
        commit: { type: "boolean" },
        redo: { type: "boolean" },
        help: { type: "boolean", short: "h" },
        limit: { type: "string" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (e) {
    throw new BankSyncError("usage", e instanceof Error ? e.message : String(e));
  }
  if (values.help) return { kind: "help" };
  if (!values.email) throw new BankSyncError("usage", "Falta --email <email de moneytor>.");
  if (!z.email().safeParse(values.email).success) {
    throw new BankSyncError("usage", "--email no es un email válido.");
  }
  let limit = MAX_ITEMS;
  if (values.limit !== undefined) {
    const n = Number(values.limit);
    if (!/^\d+$/.test(values.limit) || !Number.isInteger(n) || n < 1 || n > MAX_ITEMS) {
      throw new BankSyncError("usage", `--limit debe ser un entero entre 1 y ${MAX_ITEMS}.`);
    }
    limit = n;
  }
  return {
    kind: "run",
    email: values.email,
    commit: values.commit === true,
    limit,
    redo: values.redo === true,
  };
}

export function buildSuggestHelp(): string {
  return `Uso: pnpm categorize-suggest --email <email> [--commit] [--limit N] [--redo]

Pide a Codex CLI propuestas de categoría para los movimientos pendientes («Por categorizar»)
y las guarda para aceptarlas en /movimientos/por-categorizar. Nunca categoriza por sí solo.

Opciones:
  --email <email>   Email de moneytor del usuario (obligatorio).
  --commit          Escribe las propuestas. Sin esta opción es un ensayo (dry-run) que no escribe.
  --limit N         Máximo de movimientos a procesar, de 1 a ${MAX_ITEMS} (por defecto ${MAX_ITEMS}).
  --redo            Incluye también los que ya tenían propuesta y la regenera.
  -h, --help        Muestra esta ayuda.

Variables de entorno:
  MONEYTOR_CODEX_BIN            Ruta del binario codex (por defecto, «codex» del PATH).
  MONEYTOR_CODEX_MODEL          Modelo a usar (por defecto, el de Codex).
  MONEYTOR_CODEX_USER_CONFIG=1  No pasa --ignore-user-config/--ignore-rules a Codex.

Detalle en docs/bank-sync.md (Propuestas de categoría con Codex).
`;
}
