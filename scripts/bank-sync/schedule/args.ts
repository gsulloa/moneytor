// Parseo de subcomandos de pnpm bank-sync:schedule. Lanza BankSyncError("usage").
import { parseArgs } from "node:util";
import { BankSyncError } from "../core/errors.ts";
import { isSchedulableProvider, LAUNCH_CHROME_SCHEDULED, SCHEDULABLE_PROVIDERS } from "./constants.ts";
import type { SchedulableProviderId } from "./constants.ts";
import type { InstallOptions } from "./commands.ts";

export type ScheduleCommand =
  | { kind: "help" }
  | { kind: "install"; options: InstallOptions }
  | { kind: "uninstall"; forgetCredentials: boolean; dryRun: boolean }
  | { kind: "status" }
  | { kind: "run-now"; noNotify: boolean; dryRun: boolean }
  | { kind: "run" } // uso interno (launchd)
  | { kind: "resume"; provider: SchedulableProviderId };

function parseProviderList(raw: string, flag: string): SchedulableProviderId[] {
  const list = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  for (const p of list) {
    if (!isSchedulableProvider(p)) {
      throw usage(`Proveedor no agendable «${p}» en ${flag}. Opciones: ${SCHEDULABLE_PROVIDERS.join(", ")}.`);
    }
  }
  if (list.length === 0) throw usage(`Indica al menos un proveedor en ${flag}.`);
  return [...new Set(list)] as SchedulableProviderId[];
}

function usage(message: string): BankSyncError {
  return new BankSyncError("usage", message);
}

function parse<T extends Record<string, { type: "string" | "boolean"; short?: string }>>(
  args: string[],
  options: T,
  allowPositionals = false,
) {
  try {
    return parseArgs({
      args,
      options: { ...options, help: { type: "boolean", short: "h" } },
      strict: true,
      allowPositionals,
    });
  } catch (e) {
    throw usage(`Opción inválida: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export function parseScheduleArgs(argv: string[]): ScheduleCommand {
  const [sub, ...rest] = argv;
  if (sub === undefined || sub === "-h" || sub === "--help" || sub === "help") return { kind: "help" };
  switch (sub) {
    case "install": {
      const { values } = parse(rest, {
        email: { type: "string" },
        at: { type: "string" },
        providers: { type: "string" },
        headful: { type: "string" },
        headless: { type: "string" },
        "once-daily": { type: "string" },
        "keep-days": { type: "string" },
        "dry-run": { type: "boolean" },
      });
      if (values.help) return { kind: "help" };
      let providers: SchedulableProviderId[] | null = null;
      if (values.providers !== undefined) {
        const list = values.providers
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s !== "");
        for (const p of list) {
          if (!isSchedulableProvider(p)) {
            throw usage(
              `Proveedor no agendable «${p}». Opciones: ${SCHEDULABLE_PROVIDERS.join(", ")}.`,
            );
          }
        }
        if (list.length === 0) throw usage("Indica al menos un proveedor en --providers.");
        providers = [...new Set(list)] as SchedulableProviderId[];
      }
      const headful =
        values.headful !== undefined ? parseProviderList(values.headful, "--headful") : [];
      const headless =
        values.headless !== undefined ? parseProviderList(values.headless, "--headless") : [];
      const launch = headless.filter((p) => LAUNCH_CHROME_SCHEDULED.includes(p));
      if (launch.length > 0) {
        throw usage(
          `«${launch.join(", ")}» corre siempre con ventana (Google Chrome con --launch-chrome); no admite --headless.`,
        );
      }
      const onceDailyRaw = values["once-daily"];
      const onceDaily =
        onceDailyRaw === undefined
          ? null
          : onceDailyRaw.trim() === "none"
            ? []
            : parseProviderList(onceDailyRaw, "--once-daily");
      const both = headful.filter((p) => headless.includes(p));
      if (both.length > 0) {
        throw usage(`«${both.join(", ")}» está en --headful y en --headless a la vez.`);
      }
      let keepDays: number | null = null;
      if (values["keep-days"] !== undefined) {
        const n = Number(values["keep-days"]);
        if (!/^\d+$/.test(values["keep-days"]) || n < 1 || n > 90) {
          throw usage("--keep-days debe ser un entero entre 1 y 90.");
        }
        keepDays = n;
      }
      return {
        kind: "install",
        options: {
          email: values.email?.trim() || null,
          at: values.at ?? null,
          providers,
          keepDays,
          headful,
          headless,
          onceDaily,
          dryRun: values["dry-run"] === true,
        },
      };
    }
    case "uninstall": {
      const { values } = parse(rest, {
        "forget-credentials": { type: "boolean" },
        "dry-run": { type: "boolean" },
      });
      if (values.help) return { kind: "help" };
      return {
        kind: "uninstall",
        forgetCredentials: values["forget-credentials"] === true,
        dryRun: values["dry-run"] === true,
      };
    }
    case "status": {
      const { values } = parse(rest, {});
      return values.help ? { kind: "help" } : { kind: "status" };
    }
    case "run-now": {
      const { values } = parse(rest, {
        "no-notify": { type: "boolean" },
        "dry-run": { type: "boolean" },
      });
      if (values.help) return { kind: "help" };
      return {
        kind: "run-now",
        noNotify: values["no-notify"] === true,
        dryRun: values["dry-run"] === true,
      };
    }
    case "run": {
      const { values } = parse(rest, {});
      return values.help ? { kind: "help" } : { kind: "run" };
    }
    case "resume": {
      const { values, positionals } = parse(rest, {}, true);
      if (values.help) return { kind: "help" };
      const p = positionals[0];
      if (positionals.length !== 1 || p === undefined) {
        throw usage(`Uso: pnpm bank-sync:schedule resume <${SCHEDULABLE_PROVIDERS.join("|")}>`);
      }
      if (!isSchedulableProvider(p)) {
        throw usage(`Proveedor no agendable «${p}». Opciones: ${SCHEDULABLE_PROVIDERS.join(", ")}.`);
      }
      return { kind: "resume", provider: p };
    }
    default:
      throw usage(`Subcomando desconocido «${sub}». Usa --help para ver las opciones.`);
  }
}

export function buildScheduleHelp(): string {
  return [
    "Uso: pnpm bank-sync:schedule <subcomando> [opciones]",
    "",
    "Agenda corridas recurrentes de bank-sync (Banco de Chile, Banco Falabella, Santander España y Wise) en macOS con un LaunchAgent.",
    "",
    "Subcomandos:",
    "  install     Guarda las credenciales en el Llavero e instala el LaunchAgent.",
    "              --email <email>        Email de tu usuario de moneytor (obligatorio la primera vez).",
    "              --at <HH:MM,HH:MM>     Horarios (máximo 4). Por defecto 09:30,21:00.",
    "              --providers <lista>    bancochile,falabella,santander-es,wise (por defecto, todos menos wise).",
    "              --once-daily <lista>   Proveedores que corren como máximo una vez al día (por defecto: wise; none = ninguno).",
    "              --headful <lista>      Bancos que corren con ventana visible (por defecto: todos).",
    "              --headless <lista>     Bancos que corren sin ventana (por defecto: ninguno).",
    "              --keep-days <n>        Días de logs que se conservan (1-90, por defecto 14).",
    "              --dry-run              Muestra el plist y los comandos sin escribir nada.",
    "  uninstall   Quita el LaunchAgent y el estado.",
    "              --forget-credentials   Borra también las credenciales del Llavero.",
    "              --dry-run              Muestra lo que haría.",
    "  status      Muestra si está cargado, la próxima corrida, la última por banco y las pausas.",
    "  run-now     Corre ahora el mismo wrapper que launchd (con --commit; respeta las pausas).",
    "              --no-notify            No manda notificaciones de macOS.",
    "              --dry-run              No lanza nada: muestra qué correría.",
    "  resume <proveedor>   Reanuda un banco pausado por clave rechazada o bloqueada.",
    "",
    "Guía: docs/bank-sync.md (sección «Corridas programadas (macOS)»)",
  ].join("\n");
}
