// Efectos reales: comandos del sistema (con stdin) y apertura del navegador. Sin tests (guard anti-test).
import { spawn } from "node:child_process";
import type { CommandResult } from "../../bank-sync/schedule/system.ts";
import { assertNotUnderTest } from "../../bank-sync/schedule/system.ts";
import type { Cmd } from "../../bank-sync/schedule/plist.ts";

export interface ReceiptsRunner {
  /** stdin ignorado */
  run(c: Cmd): Promise<CommandResult>;
  /** escribe `input` por stdin y lo cierra */
  runWithInput(c: Cmd, input: string): Promise<CommandResult>;
}

function exec(c: Cmd, input: string | null): Promise<CommandResult> {
  return new Promise((resolve) => {
    const child = spawn(c.cmd, c.args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    child.on("error", () => resolve({ code: 127, stdout: "", stderr: "" }));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    // Sin entrada, stdin se cierra de inmediato (equivale a ignorarlo).
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}

export function createReceiptsRunner(): ReceiptsRunner {
  assertNotUnderTest();
  return {
    run: (c) => exec(c, null),
    runWithInput: (c, input) => exec(c, input),
  };
}

export function openUrl(url: string): void {
  assertNotUnderTest();
  try {
    const child = spawn("/usr/bin/open", [url], { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // El usuario puede abrir la URL a mano.
  }
}
