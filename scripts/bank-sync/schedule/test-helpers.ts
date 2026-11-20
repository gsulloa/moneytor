// Ayudas para los tests del agendador. Solo las importan los *.test.ts.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import type { ChromiumProbe } from "./chromium.ts";
import type { Cmd } from "./plist.ts";
import type { ChildResult, ChildSpec, CommandResult, SpawnChild, SystemRunner } from "./system.ts";

const created: string[] = [];
let hooked = false;

/** Carpeta temporal que se borra al terminar el archivo de test. */
export function tmpDir(prefix = "bs-sched-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  created.push(d);
  if (!hooked) {
    hooked = true;
    after(() => {
      for (const p of created.splice(0)) rmSync(p, { recursive: true, force: true });
    });
  }
  return d;
}

export type FakeRunner = SystemRunner & {
  runs: Cmd[];
  interactives: Cmd[];
};

/** `respond` decide el resultado de cada `run`; por defecto, éxito con stdout vacío. */
export function createFakeRunner(respond?: (c: Cmd) => Partial<CommandResult>): FakeRunner {
  const runs: Cmd[] = [];
  const interactives: Cmd[] = [];
  return {
    runs,
    interactives,
    async run(c) {
      runs.push(c);
      return { code: 0, stdout: "", stderr: "", ...(respond?.(c) ?? {}) };
    },
    async interactive(c) {
      interactives.push(c);
      return 0;
    },
  };
}

export type FakeSpawner = SpawnChild & { calls: ChildSpec[] };

/** `behave` corre cuando se lanza el hijo: puede emitir líneas y devuelve el resultado. */
export function createFakeSpawner(
  behave: (spec: ChildSpec, index: number) => Promise<Partial<ChildResult>> | Partial<ChildResult>,
): FakeSpawner {
  const calls: ChildSpec[] = [];
  const fn = (async (spec: ChildSpec) => {
    calls.push(spec);
    const r = await behave(spec, calls.length - 1);
    return { exitCode: 0, signal: null, timedOut: false, aborted: false, ...r };
  }) as FakeSpawner;
  fn.calls = calls;
  return fn;
}

export type FakeChromium = ChromiumProbe & { present: boolean };

/** Chromium falso: path fijo bajo browsersPath (revisión 1254), presencia mutable, sin fs. */
export function createFakeChromium(browsersPath: string, present = true): FakeChromium {
  const fake: FakeChromium = {
    browsersPath,
    present,
    async executablePath() {
      return join(browsersPath, "chromium-1254", "chrome-mac-arm64", "Chromium.app");
    },
    exists() {
      return fake.present;
    },
  };
  return fake;
}
