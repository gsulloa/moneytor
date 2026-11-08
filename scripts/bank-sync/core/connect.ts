// Lógica pura de --connect (conectarse al Chrome del usuario por CDP) y del subcomando `chrome`.
import { join } from "node:path";
import { parseArgs } from "node:util";
import { BankSyncError } from "./errors.ts";

export const DEFAULT_CDP_PORT = 9222;
export const DEFAULT_CONNECT_URL = "http://127.0.0.1:9222";
export const CHROME_PROFILE_SUBDIR = ".bank-sync/chrome-profile"; // relativo al HOME, NO al repo

function usage(message: string): BankSyncError {
  return new BankSyncError("usage", message);
}

/** Saca --connect / --connect=<v> de args (argv sin el proveedor). */
export function extractConnectFlag(args: readonly string[]): {
  rest: string[];
  raw: string | null | undefined; // undefined = no vino; null = vino sin valor; string = valor
} {
  const rest: string[] = [];
  let raw: string | null | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    let value: string | null;
    if (a === "--connect") {
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        value = next;
        i++;
      } else {
        value = null;
      }
    } else if (a.startsWith("--connect=")) {
      value = a.slice("--connect=".length);
      if (value === "") {
        throw usage(
          "--connect= vino sin valor. Usa --connect (por defecto http://127.0.0.1:9222) o --connect <url>.",
        );
      }
    } else {
      rest.push(a);
      continue;
    }
    if (raw !== undefined) throw usage("--connect aparece más de una vez.");
    raw = value;
  }
  return { rest, raw };
}

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === "localhost" || h === "[::1]" || h === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)
  );
}

export function resolveConnectUrl(raw: string | null): string {
  if (raw === null) return DEFAULT_CONNECT_URL;
  const v = raw.trim();
  if (/^\d+$/.test(v)) {
    const n = Number(v);
    if (n < 1 || n > 65535) throw usage(`Puerto inválido en --connect: «${v}» (1–65535).`);
    return `http://127.0.0.1:${n}`;
  }
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw usage(
      `--connect espera una URL como http://127.0.0.1:9222 o un puerto (recibido «${v}»).`,
    );
  }
  if (!["http:", "https:", "ws:", "wss:"].includes(u.protocol)) {
    throw usage(`--connect solo acepta http(s):// o ws(s):// (recibido «${v}»).`);
  }
  if (!isLoopbackHost(u.hostname)) {
    throw usage(
      "--connect solo acepta direcciones locales (127.0.0.1, localhost o [::1]). Exponer la depuración remota de Chrome en la red permitiría a otros controlar tu navegador con tus sesiones abiertas.",
    );
  }
  return u.protocol === "http:" || u.protocol === "https:" ? u.origin : u.toString();
}

export function connectConflict(o: {
  connect: string | null;
  headful: boolean;
  saveSession: boolean;
}): string | null {
  if (o.connect === null) return null;
  if (o.headful) {
    return "--connect no se combina con --headful: el navegador ya es tu Chrome y está visible. Quita --headful.";
  }
  if (o.saveSession) {
    return "--connect no se combina con --save-session: la sesión vive en el perfil de tu Chrome (~/.bank-sync/chrome-profile), no en .bank-sync/sessions/. Quita --save-session.";
  }
  return null;
}

export type ChromeLaunchSpec = { command: string; args: string[]; profileDir: string };

export function chromeExecutable(platform: NodeJS.Platform): string | null {
  if (platform === "darwin") return "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (platform === "linux") return "google-chrome";
  return null;
}

export function chromeProfileDir(home: string): string {
  return join(home, ".bank-sync", "chrome-profile");
}

export function chromeLaunchSpec(o: {
  platform: NodeJS.Platform;
  home: string;
  port: number;
}): ChromeLaunchSpec {
  const command = chromeExecutable(o.platform);
  if (command === null) {
    throw new BankSyncError(
      "config",
      `pnpm bank-sync chrome solo funciona en macOS y Linux. Abre Chrome a mano con --remote-debugging-port=${o.port} --remote-debugging-address=127.0.0.1 --user-data-dir=<carpeta de perfil dedicada>.`,
    );
  }
  const profileDir = chromeProfileDir(o.home);
  return {
    command,
    args: [
      `--remote-debugging-port=${o.port}`,
      "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${profileDir}`,
    ],
    profileDir,
  };
}

export function chromeManualCommand(platform: NodeJS.Platform, port: number): string {
  const flags = `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1 --user-data-dir="$HOME/${CHROME_PROFILE_SUBDIR}"`;
  if (platform === "darwin") {
    return `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ${flags}`;
  }
  if (platform === "linux") return `google-chrome ${flags}`;
  return `<ruta a Chrome> ${flags}`;
}

export function portFromConnectUrl(url: string): number {
  const u = new URL(url);
  if (u.port) return Number(u.port);
  return u.protocol === "https:" || u.protocol === "wss:" ? 443 : 80;
}

export function notListeningMessage(url: string, platform: NodeJS.Platform): string {
  const p = portFromConnectUrl(url);
  const portFlag = p !== DEFAULT_CDP_PORT ? ` --port ${p}` : "";
  return [
    `No hay un Chrome escuchando en ${url}.`,
    `Ábrelo con:  pnpm bank-sync chrome${portFlag}`,
    `O a mano:    ${chromeManualCommand(platform, p)}`,
    "Inicia sesión en el sitio en esa ventana y vuelve a correr con --connect.",
  ].join("\n");
}

export function classifyConnectError(message: string): "not_listening" | "other" {
  return /ECONNREFUSED|ECONNRESET|EHOSTUNREACH|socket hang up/i.test(message)
    ? "not_listening"
    : "other";
}

export function parseChromeArgs(
  argv: readonly string[],
): { kind: "help" } | { kind: "run"; port: number } {
  let values: { port?: string; help?: boolean };
  try {
    values = parseArgs({
      args: [...argv],
      options: { port: { type: "string" }, help: { type: "boolean", short: "h" } },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (e) {
    throw usage(`Opción inválida para chrome: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (values.help === true) return { kind: "help" };
  if (values.port === undefined) return { kind: "run", port: DEFAULT_CDP_PORT };
  const p = values.port.trim();
  const n = /^\d+$/.test(p) ? Number(p) : Number.NaN;
  if (!(n >= 1024 && n <= 65535)) throw usage("--port debe ser un número entre 1024 y 65535.");
  return { kind: "run", port: n };
}

export function buildChromeHelp(platform: NodeJS.Platform): string {
  return [
    "Uso: pnpm bank-sync chrome [--port <n>]",
    "",
    `Abre Google Chrome con un perfil dedicado (~/${CHROME_PROFILE_SUBDIR}) y depuración remota`,
    "escuchando solo en 127.0.0.1 (puerto por defecto 9222). Inicia sesión a mano en el sitio y",
    "luego corre pnpm bank-sync <proveedor> --email <email> --connect.",
    "",
    "Comando manual equivalente:",
    `  ${chromeManualCommand(platform, DEFAULT_CDP_PORT)}`,
    "",
    "Cierra ese Chrome al terminar: mientras está abierto, cualquier proceso de tu computador podría controlarlo.",
  ].join("\n");
}
