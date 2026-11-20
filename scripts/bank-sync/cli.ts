// Entrada: pnpm bank-sync <proveedor> --email <email> [opciones]  (ver docs/bank-sync.md)
import "./core/browsers-env.ts"; // primero: fija PLAYWRIGHT_BROWSERS_PATH (#126)
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { buildHelp, findParamCollisions, parseCli, resolveCaptureDir } from "./core/args.ts";
import { runChromeCommand } from "./core/chrome.ts";
import { BankSyncError, EXIT_CODES, exitCodeFor, wasReported } from "./core/errors.ts";
import { formatEvent } from "./core/events.ts";
import type { BankSyncEvent } from "./core/events.ts";
import { acquireLock, lockPath, readLock, releaseLock } from "./core/lock.ts";
import { PENDING_UNIT, PROVIDERS } from "./core/registry.ts";
import { createSecretScrubber } from "./core/secrets.ts";
import type { SecretScrubber } from "./core/secrets.ts";
import { runSync } from "./core/run.ts";
import type { BankProvider, ProviderId } from "./core/provider.ts";
import { isSchedulableProvider, SCHEDULE_LABELS } from "./schedule/constants.ts";
import { clearPauseAfterManualSuccess } from "./schedule/state.ts";
import { todayInTimeZone } from "../../src/lib/periods.ts";
import { isBankSyncProviderId } from "../../src/lib/transaction-source.ts";

let providerIdForEvents: ProviderId | null = null;
let jsonEvents = false;

function emitEvent(e: BankSyncEvent): void {
  process.stderr.write(`${formatEvent(e)}\n`);
}

function hhmm(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "?";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function main(argv: string[], scrubber: SecretScrubber): Promise<number> {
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

  jsonEvents = argv.includes("--json-events");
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

  providerIdForEvents = parsed.providerId;
  jsonEvents = parsed.common.jsonEvents;
  const common = {
    ...parsed.common,
    capture: parsed.common.capture ? resolveCaptureDir(parsed.common.capture, cwd) : null,
  };
  // Lock: el hijo del wrapper programado recibe el token por env y no lo vuelve a tomar.
  const path = lockPath(cwd);
  const inherited = process.env.BANK_SYNC_LOCK_TOKEN;
  const existing = inherited ? readLock(path) : null;
  const isWrapperChild = existing !== null && existing !== "corrupt" && existing.token === inherited;
  const token = randomUUID();
  if (!isWrapperChild) {
    const lock = acquireLock(path, {
      pid: process.pid,
      token,
      owner: "manual",
      startedAt: new Date().toISOString(),
    });
    if (!lock.ok) {
      const h = lock.holder;
      throw new BankSyncError(
        "locked",
        `Hay otra corrida de bank-sync en curso (pid ${h.pid}, ${h.owner === "scheduled" ? "programada" : "manual"}, desde ${hhmm(h.startedAt)}). Espera a que termine; si no hay ninguna, borra .bank-sync/run.lock.`,
      );
    }
    if (lock.stolenFrom !== null) {
      process.stderr.write("Aviso: se liberó un lock abandonado de bank-sync.\n");
    }
  }
  let summary;
  try {
    summary = await runSync(
      {
        providerId: parsed.providerId,
        common,
        providerValues: parsed.providerValues,
        repoRoot: cwd,
        today,
      },
      provider,
      { scrubber, emit: jsonEvents ? emitEvent : undefined },
    );
  } finally {
    if (!isWrapperChild) releaseLock(path, token);
  }
  if (jsonEvents) {
    emitEvent({ v: 1, type: "result", provider: parsed.providerId, summary });
  }
  if (!process.env.BANK_SYNC_LOCK_TOKEN && isSchedulableProvider(parsed.providerId)) {
    try {
      if (clearPauseAfterManualSuccess(cwd, parsed.providerId, new Date())) {
        process.stderr.write(
          `Agenda: ${SCHEDULE_LABELS[parsed.providerId]} estaba pausado; se reanuda en la próxima corrida programada. Si cambiaste la clave, actualízala con pnpm bank-sync:schedule install.\n`,
        );
      }
    } catch {
      // nunca falla por esto
    }
  }
  if (summary.missingLinked.length > 0) {
    process.stderr.write(
      `Corrida parcial: no se encontraron cuentas enlazadas en el banco (${summary.missingLinked.join(", ")}). Salida ${EXIT_CODES.partial}.\n`,
    );
    return EXIT_CODES.partial;
  }
  return 0;
}

const scrubber = createSecretScrubber();
main(process.argv.slice(2), scrubber)
  .then((code) => {
    process.exitCode = code;
  })
  .catch((e: unknown) => {
    const emitError = (err: unknown) => {
      if (!jsonEvents) return;
      emitEvent({
        v: 1,
        type: "error",
        provider: providerIdForEvents,
        code: err instanceof BankSyncError ? err.code : "unexpected",
        exitCode: exitCodeFor(err),
      });
    };
    const debug = process.env.BANK_SYNC_DEBUG === "1";
    if (wasReported(e)) {
      process.exitCode = exitCodeFor(e);
      emitError(e);
      if (debug && e instanceof Error && !(e instanceof BankSyncError) && e.stack) {
        process.stderr.write(`${scrubber.text(e.stack)}\n`);
      }
      return;
    }
    if (e instanceof BankSyncError) {
      const msg = scrubber.text(e.message);
      if (e.code === "usage") {
        process.stderr.write(`Error: ${msg}\nUsa --help para ver las opciones.\n`);
      } else {
        process.stderr.write(`Error: ${msg}\n`);
      }
      process.exitCode = exitCodeFor(e);
      emitError(e);
      return;
    }
    const msg = scrubber.text(e instanceof Error ? e.message : String(e));
    process.stderr.write(`Error inesperado: ${msg}\n`);
    if (debug && e instanceof Error && e.stack) process.stderr.write(`${scrubber.text(e.stack)}\n`);
    process.exitCode = exitCodeFor(e);
    emitError(e);
  });
