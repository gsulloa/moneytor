// Efectos reales del agendador: comandos del sistema y procesos hijo. Sin tests (guard anti-test).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import type { ChromiumProbe } from "./chromium.ts";
import { formatCmd } from "./plist.ts";
import type { Cmd } from "./plist.ts";

export type CommandResult = { code: number; stdout: string; stderr: string };
export interface SystemRunner {
  /** stdio capturado, stdin ignorado */
  run(c: Cmd): Promise<CommandResult>;
  /** stdio "inherit" (para security add-generic-password -w) */
  interactive(c: Cmd): Promise<number>;
}
export type ChildSpec = {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal?: AbortSignal;
  onStdoutLine(line: string): void;
  onStderrLine(line: string): void;
};
export type ChildResult = {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  aborted: boolean;
};
export type SpawnChild = (spec: ChildSpec) => Promise<ChildResult>;

export function assertNotUnderTest(): void {
  if (process.env.NODE_TEST_CONTEXT !== undefined) {
    throw new Error("system runner real prohibido en tests");
  }
}

export function createSystemRunner(): SystemRunner {
  assertNotUnderTest();
  return {
    run(c) {
      return new Promise((resolve) => {
        const child = spawn(c.cmd, c.args, { stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
        child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
        child.on("error", (e) => resolve({ code: 127, stdout, stderr: stderr + e.message }));
        child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
      });
    },
    interactive(c) {
      return new Promise((resolve) => {
        const child = spawn(c.cmd, c.args, { stdio: "inherit" });
        child.on("error", () => resolve(127));
        child.on("close", (code) => resolve(code ?? 1));
      });
    },
  };
}

/** Dry-run: imprime cada comando y devuelve éxito sin ejecutar nada. */
export function createPrintingRunner(out: (line: string) => void): SystemRunner {
  return {
    async run(c) {
      out(`$ ${formatCmd(c)}`);
      return { code: 0, stdout: "", stderr: "" };
    },
    async interactive(c) {
      out(`$ ${formatCmd(c)}`);
      return 0;
    },
  };
}

/** Efecto real: carga Playwright (dinámico) para ubicar Chromium. El caller ya fijó PLAYWRIGHT_BROWSERS_PATH. */
export function createChromiumProbe(browsersPath: string): ChromiumProbe {
  assertNotUnderTest();
  return {
    browsersPath,
    async executablePath() {
      const pw = await import("playwright");
      return pw.chromium.executablePath();
    },
    exists: existsSync,
  };
}

export function createChildSpawner(): SpawnChild {
  assertNotUnderTest();
  return (spec) =>
    new Promise((resolve) => {
      const child = spawn(spec.command, spec.args, {
        cwd: spec.cwd,
        env: spec.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      createInterface({ input: child.stdout }).on("line", spec.onStdoutLine);
      createInterface({ input: child.stderr }).on("line", spec.onStderrLine);
      let timedOut = false;
      let aborted = false;
      let killTimer: NodeJS.Timeout | null = null;
      const terminate = () => {
        child.kill("SIGTERM");
        killTimer ??= setTimeout(() => child.kill("SIGKILL"), 10_000);
      };
      const timer = setTimeout(() => {
        timedOut = true;
        terminate();
      }, spec.timeoutMs);
      const onAbort = () => {
        aborted = true;
        terminate();
      };
      if (spec.signal?.aborted) onAbort();
      else spec.signal?.addEventListener("abort", onAbort, { once: true });
      const finish = (exitCode: number | null, signal: string | null) => {
        clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
        spec.signal?.removeEventListener("abort", onAbort);
        resolve({ exitCode, signal, timedOut, aborted });
      };
      child.on("error", () => finish(null, null));
      child.on("close", (code, signal) => finish(code, signal));
    });
}
