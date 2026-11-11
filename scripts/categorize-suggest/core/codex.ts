// Ejecución de `codex exec` (CLI local). El prompt va por stdin, nunca en argv; stdout y stderr
// se ignoran (solo se lee el archivo de salida); el entorno del proceso va por lista blanca.
import { spawn } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

export type CodexErrorKind = "not_installed" | "timeout" | "failed" | "no_output";
export class CodexError extends Error {
  readonly kind: CodexErrorKind;
  constructor(kind: CodexErrorKind, message: string) {
    super(message);
    this.name = "CodexError";
    this.kind = kind;
  }
}

export type CodexRequest = { prompt: string; schema: Record<string, unknown>; timeoutMs: number };
/** Devuelve el contenido de la respuesta final de Codex. */
export type CodexRunner = (req: CodexRequest) => Promise<string>;
export const CODEX_TIMEOUT_MS = 180_000;

export function buildCodexArgs(o: {
  workDir: string;
  schemaPath: string;
  outPath: string;
  model: string | null;
  ignoreUserConfig: boolean;
}): string[] {
  const args = [
    "exec",
    "--ephemeral",
    "--skip-git-repo-check",
    "--sandbox",
    "read-only",
    "--cd",
    o.workDir,
    "--color",
    "never",
    "--output-schema",
    o.schemaPath,
    "--output-last-message",
    o.outPath,
  ];
  if (o.ignoreUserConfig) args.push("--ignore-user-config", "--ignore-rules");
  if (o.model) args.push("-m", o.model);
  args.push("-");
  return args;
}

const ENV_ALLOWLIST = [
  "HOME",
  "USER",
  "LOGNAME",
  "PATH",
  "SHELL",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "TERM",
  "CODEX_HOME",
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "SSL_CERT_FILE",
];

/** Solo las variables de la lista blanca: nunca DATABASE_URL*, claves de bancos ni tokens de Gmail. */
export type Env = Record<string, string | undefined>;

export function codexEnv(env: Env): Env {
  const out: Env = {};
  for (const k of ENV_ALLOWLIST) {
    const v = env[k];
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export function findOnPath(bin: string, pathVar: string): string | null {
  for (const dir of pathVar.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, bin);
    try {
      if (!existsSync(candidate)) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // no ejecutable: siguiente
    }
  }
  return null;
}

export function createCodexRunner(env: Env): CodexRunner {
  const bin = env.MONEYTOR_CODEX_BIN || "codex";
  const model = env.MONEYTOR_CODEX_MODEL || null;
  const ignoreUserConfig = env.MONEYTOR_CODEX_USER_CONFIG !== "1";
  return async ({ prompt, schema, timeoutMs }) => {
    const dir = await mkdtemp(join(tmpdir(), "moneytor-codex-"));
    let timer: NodeJS.Timeout | undefined;
    try {
      const workDir = join(dir, "work");
      await mkdir(workDir);
      const schemaPath = join(dir, "schema.json");
      const outPath = join(dir, "out.json");
      await writeFile(schemaPath, JSON.stringify(schema), "utf8");
      const args = buildCodexArgs({ workDir, schemaPath, outPath, model, ignoreUserConfig });
      const child = spawn(bin, args, {
        stdio: ["pipe", "ignore", "ignore"],
        env: codexEnv(env) as NodeJS.ProcessEnv,
        cwd: workDir,
      });
      child.stdin.on("error", () => {});
      child.stdin.end(prompt);
      const code = await new Promise<number | null>((resolve, reject) => {
        child.on("error", (e: NodeJS.ErrnoException) => {
          reject(
            e.code === "ENOENT"
              ? new CodexError(
                  "not_installed",
                  "Codex CLI no está instalado o no está en el PATH (instálalo o define MONEYTOR_CODEX_BIN).",
                )
              : new CodexError("failed", "No se pudo lanzar Codex."),
          );
        });
        timer = setTimeout(() => {
          child.kill("SIGTERM");
          setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
          }, 5000).unref();
          reject(new CodexError("timeout", `Codex no respondió en ${timeoutMs / 1000} s.`));
        }, timeoutMs);
        child.on("exit", (c) => resolve(c));
      });
      if (code !== 0) {
        throw new CodexError(
          "failed",
          `Codex terminó con código ${code}. ¿Iniciaste sesión con «codex login»?`,
        );
      }
      let text = "";
      try {
        text = await readFile(outPath, "utf8");
      } catch {
        text = "";
      }
      if (text.trim() === "") throw new CodexError("no_output", "Codex no dejó respuesta.");
      return text;
    } finally {
      if (timer) clearTimeout(timer);
      await rm(dir, { recursive: true, force: true });
    }
  };
}
