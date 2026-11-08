// Entrada: pnpm bank-sync <proveedor> --email <email> [opciones]  (ver docs/bank-sync.md)
import { existsSync } from "node:fs";
import { join } from "node:path";
import { buildHelp, findParamCollisions, parseCli, resolveCaptureDir } from "./core/args.ts";
import { runChromeCommand } from "./core/chrome.ts";
import { BankSyncError, wasReported } from "./core/errors.ts";
import { PENDING_UNIT, PROVIDERS } from "./core/registry.ts";
import { createRedactor } from "./core/sanitize.ts";
import { runSync } from "./core/run.ts";
import type { BankProvider } from "./core/provider.ts";
import { todayInTimeZone } from "../../src/lib/periods.ts";
import { isBankSyncProviderId } from "../../src/lib/transaction-source.ts";

async function main(argv: string[], redactor: ReturnType<typeof createRedactor>): Promise<number> {
  const cwd = process.cwd();
  if (!existsSync(join(cwd, "scripts/bank-sync/cli.ts"))) {
    process.stderr.write("Error: ejecuta `pnpm bank-sync` desde la raíz del repo.\n");
    return 2;
  }
  if (argv[0] === "chrome") return runChromeCommand(argv.slice(1));
  if (existsSync(join(cwd, ".env.local"))) {
    try {
      process.loadEnvFile(join(cwd, ".env.local"));
    } catch {
      // Si no se puede leer, se usan las variables del entorno.
    }
  }

  const today = todayInTimeZone();
  const first = argv[0];
  let provider: BankProvider | null = null;
  if (first && isBankSyncProviderId(first)) {
    const loader = PROVIDERS[first];
    if (!loader) {
      process.stderr.write(
        `Error: el proveedor «${first}» aún no está implementado (${PENDING_UNIT[first]}).\n`,
      );
      return 2;
    }
    provider = (await loader())();
    const collisions = findParamCollisions(provider.params);
    if (collisions.length > 0) {
      process.stderr.write(
        `Error de programación: los flags del proveedor chocan con los comunes o entre sí: ${collisions.join(", ")}\n`,
      );
      return 1;
    }
  }

  const parsed = parseCli(argv, provider?.params ?? null, today);
  if (parsed.kind === "help") {
    process.stdout.write(`${buildHelp(provider, PENDING_UNIT)}\n`);
    return 0;
  }
  if (!provider) return 1; // inalcanzable: "run" siempre trae proveedor

  redactor.allow(parsed.common.email);
  const common = {
    ...parsed.common,
    capture: parsed.common.capture ? resolveCaptureDir(parsed.common.capture, cwd) : null,
  };
  await runSync(
    {
      providerId: parsed.providerId,
      common,
      providerValues: parsed.providerValues,
      repoRoot: cwd,
      today,
    },
    provider,
    { redactor },
  );
  return 0;
}

const redactor = createRedactor();
main(process.argv.slice(2), redactor)
  .then((code) => {
    process.exitCode = code;
  })
  .catch((e: unknown) => {
    const debug = process.env.BANK_SYNC_DEBUG === "1";
    if (wasReported(e)) {
      process.exitCode = e instanceof BankSyncError && e.code === "usage" ? 2 : 1;
      if (debug && e instanceof Error && !(e instanceof BankSyncError) && e.stack) {
        process.stderr.write(`${redactor.text(e.stack)}\n`);
      }
      return;
    }
    if (e instanceof BankSyncError) {
      const msg = redactor.text(e.message);
      if (e.code === "usage") {
        process.stderr.write(`Error: ${msg}\nUsa --help para ver las opciones.\n`);
        process.exitCode = 2;
      } else {
        process.stderr.write(`Error: ${msg}\n`);
        process.exitCode = 1;
      }
      return;
    }
    const msg = redactor.text(e instanceof Error ? e.message : String(e));
    process.stderr.write(`Error inesperado: ${msg}\n`);
    if (debug && e instanceof Error && e.stack) process.stderr.write(`${redactor.text(e.stack)}\n`);
    process.exitCode = 1;
  });
