// Subcomando `pnpm bank-sync chrome`: abre el Google Chrome del usuario con un perfil dedicado y
// depuración remota solo en 127.0.0.1. Sin flags que oculten la automatización.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  CHROME_PROFILE_SUBDIR,
  DEFAULT_CDP_PORT,
  buildChromeHelp,
  chromeLaunchSpec,
  chromeManualCommand,
  parseChromeArgs,
} from "./connect.ts";
import { BankSyncError } from "./errors.ts";

async function probeCdp(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(1_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runChromeCommand(
  argv: string[],
  deps?: { platform?: NodeJS.Platform; home?: string },
): Promise<number> {
  const platform = deps?.platform ?? process.platform;
  const home = deps?.home ?? homedir();
  const parsed = parseChromeArgs(argv);
  if (parsed.kind === "help") {
    process.stdout.write(`${buildChromeHelp(platform)}\n`);
    return 0;
  }
  const port = parsed.port;
  const spec = chromeLaunchSpec({ platform, home, port });
  const connectFlag = port !== DEFAULT_CDP_PORT ? ` ${port}` : "";

  if (await probeCdp(port)) {
    process.stdout.write(
      `Ya hay un navegador con depuración remota en http://127.0.0.1:${port}. Úsalo con --connect${connectFlag}.\n`,
    );
    return 0;
  }
  if (platform === "darwin" && !existsSync(spec.command)) {
    throw new BankSyncError(
      "config",
      `No se encontró Google Chrome en /Applications. Instálalo o ábrelo a mano con: ${chromeManualCommand(platform, port)}`,
    );
  }

  await mkdir(join(home, ".bank-sync"), { recursive: true, mode: 0o700 });
  await mkdir(spec.profileDir, { recursive: true, mode: 0o700 });
  await chmod(spec.profileDir, 0o700);

  const child = spawn(spec.command, spec.args, { detached: true, stdio: "ignore" });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", () => resolve());
    child.once("error", () =>
      reject(
        new BankSyncError(
          "config",
          `No se pudo abrir ${spec.command}. Instala Google Chrome o ábrelo a mano con: ${chromeManualCommand(platform, port)}`,
        ),
      ),
    );
  });
  child.unref();

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await probeCdp(port)) {
      process.stdout.write(
        [
          `Chrome abierto con el perfil ~/${CHROME_PROFILE_SUBDIR}, escuchando solo en http://127.0.0.1:${port}.`,
          "1) Inicia sesión en Wise o en tu banco en esa ventana (resuelve tú cualquier captcha).",
          `2) Corre: pnpm bank-sync <proveedor> --email <email> --connect${connectFlag}`,
          "Cierra ese Chrome al terminar: mientras está abierto, cualquier proceso de tu computador podría controlarlo.",
          "",
        ].join("\n"),
      );
      return 0;
    }
    await sleep(500);
  }
  process.stderr.write(
    `Aviso: Chrome se abrió pero no responde en el puerto ${port}. Si ya tenías abierto un Chrome con ese perfil sin depuración, ciérralo y vuelve a correr pnpm bank-sync chrome.\n`,
  );
  return 1;
}
