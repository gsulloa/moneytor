// Logs por stderr y tabla por stdout, siempre a través del redactor.
import type { Logger } from "./provider.ts";
import type { Redactor } from "./sanitize.ts";

export function createLogger(redactor: Redactor, opts?: { debug?: boolean }): Logger {
  const write = (prefix: string, msg: string) => {
    process.stderr.write(`${prefix}${redactor.text(msg)}\n`);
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

/** Escribe en stdout (ya enmascarado), con salto de línea final. */
export function writeOut(redactor: Redactor, text: string): void {
  process.stdout.write(`${redactor.text(text)}\n`);
}
