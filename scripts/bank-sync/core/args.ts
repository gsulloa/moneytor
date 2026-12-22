// Parseo de argumentos, rango de fechas, carpeta de captura y ayuda. Puro (salvo node:util/node:path).
import { isAbsolute, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { addDays, rangeDays } from "../../../src/lib/periods.ts";
import {
  BANK_SYNC_PROVIDER_IDS,
  isBankSyncProviderId,
} from "../../../src/lib/transaction-source.ts";
import { isValidIsoDate } from "../../../src/lib/transactions.ts";
import { connectConflict, extractConnectFlag, resolveConnectUrl } from "./connect.ts";
import { BankSyncError } from "./errors.ts";
import { launchChromeConflict } from "./launch-chrome.ts";
import type { DateRange, ProviderId, ProviderParamSpec } from "./provider.ts";

export const COMMON_OPTIONS = {
  email: { type: "string" },
  from: { type: "string" },
  to: { type: "string" },
  commit: { type: "boolean" },
  headful: { type: "boolean" },
  capture: { type: "string" },
  link: { type: "boolean" },
  relink: { type: "boolean" },
  "include-pending": { type: "boolean" },
  "save-session": { type: "boolean" },
  "launch-chrome": { type: "boolean" },
  "json-events": { type: "boolean" },
  "no-suggest": { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;
export const MAX_SYNC_RANGE_DAYS = 365;
export const DEFAULT_RANGE_DAYS = 30;

export type CommonArgs = {
  email: string;
  range: DateRange;
  /** true si el usuario pasó --from (manda sobre cualquier ventana por defecto del proveedor). */
  fromExplicit: boolean;
  commit: boolean;
  headful: boolean;
  capture: string | null;
  link: boolean;
  relink: boolean;
  includePending: boolean;
  saveSession: boolean;
  jsonEvents: boolean;
  noSuggest: boolean;
  connect: string | null; // URL CDP normalizada (loopback) o null
  launchChrome: boolean; // --launch-chrome (santander-es y wise)
};
export type ParsedCli =
  | { kind: "help"; providerId: ProviderId | null }
  | {
      kind: "run";
      providerId: ProviderId;
      common: CommonArgs;
      providerValues: Record<string, string | undefined>;
    };

const emailSchema = z.email();

export function resolveRange(
  input: { from?: string; to?: string },
  today: string,
): { ok: true; range: DateRange } | { ok: false; error: string } {
  const to = input.to ?? today;
  const from = input.from ?? addDays(to, -(DEFAULT_RANGE_DAYS - 1));
  if (input.from !== undefined && !isValidIsoDate(input.from)) {
    return { ok: false, error: "Fecha inválida en --from (usa AAAA-MM-DD)" };
  }
  if (input.to !== undefined && !isValidIsoDate(input.to)) {
    return { ok: false, error: "Fecha inválida en --to (usa AAAA-MM-DD)" };
  }
  if (from > to) return { ok: false, error: "--from es posterior a --to" };
  if (to > today) return { ok: false, error: `--to no puede ser posterior a hoy (${today})` };
  if (rangeDays({ start: from, end: to }) > MAX_SYNC_RANGE_DAYS) {
    return { ok: false, error: `El rango supera ${MAX_SYNC_RANGE_DAYS} días` };
  }
  return { ok: true, range: { from, to } };
}

const CAPTURE_ERROR =
  "Usa una carpeta dentro de .bank-sync/ (p. ej. --capture .bank-sync/captures) o fuera del repo, para que no quede versionada.";

/** Devuelve la ruta absoluta de la carpeta de captura o lanza BankSyncError("usage"). */
export function resolveCaptureDir(input: string, repoRoot: string): string {
  const abs = resolve(repoRoot, input);
  const rel = relative(repoRoot, abs);
  const outside = rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
  if (outside) return abs;
  if (rel === ".bank-sync" || rel.startsWith(`.bank-sync${sep}`)) return abs;
  throw new BankSyncError("usage", CAPTURE_ERROR);
}

/** Flags de proveedor que chocan con COMMON_OPTIONS o entre sí. */
export function findParamCollisions(params: readonly ProviderParamSpec[]): string[] {
  const reserved = new Set<string>(Object.keys(COMMON_OPTIONS));
  reserved.add("h");
  reserved.add("connect"); // se extrae antes de parseArgs, por eso no está en COMMON_OPTIONS
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of params) {
    const name = p.flag.replace(/^--/, "");
    if (reserved.has(name) || seen.has(name)) out.push(p.flag);
    seen.add(name);
  }
  return out;
}

function usageError(message: string): BankSyncError {
  return new BankSyncError("usage", message);
}

/** argv sin "node script". El primer positional es el proveedor. */
export function parseCli(
  argv: string[],
  params: readonly ProviderParamSpec[] | null,
  today: string,
): ParsedCli {
  const first = argv[0];
  if (first === undefined || first.startsWith("-")) {
    if (argv.includes("--help") || argv.includes("-h")) return { kind: "help", providerId: null };
    throw usageError(
      `Indica el proveedor: pnpm bank-sync <${BANK_SYNC_PROVIDER_IDS.join("|")}> …`,
    );
  }
  if (!isBankSyncProviderId(first)) {
    throw usageError(
      `Proveedor desconocido «${first}». Opciones: ${BANK_SYNC_PROVIDER_IDS.join(", ")}.`,
    );
  }
  const providerId = first;
  const specs = params ?? [];
  const options: Record<string, { type: "string" | "boolean"; short?: string }> = {
    ...COMMON_OPTIONS,
  };
  for (const p of specs) options[p.flag.replace(/^--/, "")] = { type: "string" };

  const { rest, raw: rawConnect } = extractConnectFlag(argv.slice(1));
  let values: Record<string, string | boolean | undefined>;
  try {
    values = parseArgs({
      args: rest,
      options,
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (e) {
    throw usageError(`Opción inválida: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (values.help === true) return { kind: "help", providerId };

  const email = typeof values.email === "string" ? values.email.trim() : "";
  if (!email) throw usageError("Falta --email <email> (el email de tu usuario de moneytor).");
  if (!emailSchema.safeParse(email).success) throw usageError(`Email inválido: ${email}`);

  const range = resolveRange(
    {
      from: typeof values.from === "string" ? values.from : undefined,
      to: typeof values.to === "string" ? values.to : undefined,
    },
    today,
  );
  if (!range.ok) throw usageError(range.error);

  const connect = rawConnect === undefined ? null : resolveConnectUrl(rawConnect);
  const conflict = connectConflict({
    connect,
    headful: values.headful === true,
    saveSession: values["save-session"] === true,
  });
  if (conflict) throw usageError(conflict);
  const launchChrome = values["launch-chrome"] === true;
  const launchConflict = launchChromeConflict({
    providerId,
    launchChrome,
    connect,
    headful: values.headful === true,
    saveSession: values["save-session"] === true,
  });
  if (launchConflict) throw usageError(launchConflict);

  const providerValues: Record<string, string | undefined> = {};
  for (const p of specs) {
    const v = values[p.flag.replace(/^--/, "")];
    providerValues[p.name] = typeof v === "string" ? v : undefined;
  }

  return {
    kind: "run",
    providerId,
    common: {
      email,
      range: range.range,
      fromExplicit: typeof values.from === "string",
      commit: values.commit === true,
      headful: values.headful === true,
      capture: typeof values.capture === "string" ? values.capture : null,
      link: values.link === true,
      relink: values.relink === true,
      includePending: values["include-pending"] === true,
      saveSession: values["save-session"] === true,
      jsonEvents: values["json-events"] === true,
      noSuggest: values["no-suggest"] === true,
      connect,
      launchChrome,
    },
    providerValues,
  };
}

export function buildHelp(
  provider: { id: ProviderId; label: string; params: readonly ProviderParamSpec[] } | null,
  pending: Record<ProviderId, string | null>,
): string {
  const tag = (id: ProviderId) => (pending[id] ? ` [pendiente ${pending[id]}]` : "");
  const lines = [
    "Uso: pnpm bank-sync <proveedor> --email <email> [opciones]",
    "",
    "Baja movimientos de tu banco y los agrega a moneytor solo si corresponde.",
    "Sin --commit es un ensayo (dry-run): muestra el plan y no escribe nada.",
    "",
    `Proveedores: fake (Prueba con un JSON local), falabella${tag("falabella")}, bancochile${tag("bancochile")}, wise${tag("wise")}, santander-es${tag("santander-es")}`,
    "",
    "Opciones comunes:",
    "  --email <email>        Obligatorio. Email de tu usuario de moneytor.",
    "  --from <AAAA-MM-DD>    Desde. Por defecto, hace 29 días (30 días con hoy); en santander-es, desde el último movimiento importado",
    "                         de la cuenta enlazada menos 3 días. Máximo 365 días.",
    "  --to <AAAA-MM-DD>      Hasta. Por defecto, hoy.",
    "  --commit               Escribe en la base. Sin esto, solo muestra el plan.",
    "  --link                 Pregunta a qué cuenta de moneytor corresponde cada cuenta del banco sin enlace.",
    "                         Puedes elegir una cuenta o crear una nueva.",
    "  --relink               Vuelve a preguntar por TODAS las cuentas del banco, mostrando el enlace actual (cambiar u omitir).",
    "                         Los enlaces y las cuentas creadas al enlazar se guardan aunque no uses --commit (siempre con confirmación).",
    "  --include-pending      Incluye movimientos pendientes o no facturados (puede duplicar si el banco cambia el id al contabilizar).",
    "  --headful              Abre el navegador visible (para segundo factor o captcha).",
    "  --save-session         Guarda la sesión del navegador en .bank-sync/sessions/ (permisos 0600).",
    "  --connect [url]        Usa TU Chrome abierto con pnpm bank-sync chrome (por defecto http://127.0.0.1:9222; solo direcciones locales).",
    "                         Pestaña propia que se cierra al terminar. No se combina con --headful ni --save-session.",
    "  --launch-chrome        Solo santander-es y wise: el script abre tu Google Chrome (perfil ~/.bank-sync/chrome-launch/<proveedor>)",
    "                         e inicias sesión en esa ventana (en santander-es, si la sesión expiró y configuraste credenciales, el script la inicia; ver docs).",
    "                         No se combina con --connect, --headful ni --save-session.",
    "  --capture <carpeta>    Guarda respuestas crudas (sin secretos; con datos personales, no las compartas). Debe estar dentro de .bank-sync/ o fuera del repo.",
    "  --json-events          Emite eventos JSON por stderr (lo usa pnpm bank-sync:schedule).",
    "  --no-suggest           No pide propuestas de categoría a Codex (también MONEYTOR_SUGGEST=0).",
    "  -h, --help             Muestra esta ayuda (con <proveedor>, incluye sus parámetros).",
  ];
  if (provider) {
    lines.push("", `Parámetros de ${provider.label}:`);
    for (const p of provider.params) {
      const env = p.env ? ` (env ${p.env}${p.secret ? "; secreto: si falta, se pide oculto" : ""})` : "";
      lines.push(`  ${`${p.flag} <valor>`.padEnd(22)} ${p.description}${env}`);
    }
  }
  lines.push(
    "",
    "Otros comandos:",
    "  pnpm bank-sync chrome [--port <n>]   Abre Google Chrome con un perfil dedicado y depuración local para --connect.",
    "  pnpm bank-sync:schedule <install|uninstall|status|run-now|resume>   Corridas programadas en macOS (ver docs).",
    "",
    "No pases contraseñas como argumento: quedan en el historial del shell. Usa la variable de entorno o deja que el script la pida.",
    "Base de datos: DATABASE_URL_UNPOOLED o DATABASE_URL (se lee .env.local si existe).",
    "Guía: docs/bank-sync.md",
  );
  return lines.join("\n");
}
