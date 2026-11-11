// Logs por stderr y tabla por stdout; los secretos registrados se ocultan.
import type { Logger } from "./provider.ts";
import type { SecretScrubber } from "./secrets.ts";

export function createLogger(scrubber: SecretScrubber, opts?: { debug?: boolean }): Logger {
  const write = (prefix: string, msg: string) => {
    process.stderr.write(`${prefix}${scrubber.text(msg)}\n`);
  };
  return {
    info: (m) => write("", m),
    warn: (m) => write("Aviso: ", m),
    error: (m) => write("Error: ", m),
    debug: (m) => {
      if (opts?.debug) write("[debug] ", m);
    },
  };
}

/** Escribe en stdout (sin secretos), con salto de línea final. */
export function writeOut(scrubber: SecretScrubber, text: string): void {
  process.stdout.write(`${scrubber.text(text)}\n`);
}
