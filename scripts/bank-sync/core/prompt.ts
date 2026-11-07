// Prompts por terminal: oculto (secretos) y por líneas (funciona con stdin por pipe).
import { createInterface } from "node:readline";
import { BankSyncError } from "./errors.ts";

/** Pregunta sin eco. Requiere TTY; si no hay, el llamador debe usar la variable de entorno. */
export function promptHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    return Promise.reject(
      new BankSyncError(
        "config",
        "No hay terminal interactiva para pedir el dato; usa la variable de entorno.",
      ),
    );
  }
  return new Promise<string>((resolvePrompt) => {
    process.stderr.write(question);
    let buffer = "";
    const finish = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", onData);
      process.stderr.write("\n");
      resolvePrompt(buffer);
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          finish();
          return;
        }
        if (ch === "\u0003") {
          stdin.setRawMode(false);
          process.stderr.write("\n");
          process.exit(130);
        }
        if (ch === "\u007f" || ch === "\b") {
          buffer = buffer.slice(0, -1);
          continue;
        }
        if (ch.charCodeAt(0) < 0x20) continue;
        buffer += ch;
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    stdin.on("data", onData);
  });
}

export function createLineReader(): { ask(question: string): Promise<string>; close(): void } {
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: false });
  const queue: string[] = [];
  const waiters: ((line: string) => void)[] = [];
  let closed = false;
  rl.on("line", (line) => {
    const waiter = waiters.shift();
    if (waiter) waiter(line);
    else queue.push(line);
  });
  rl.on("close", () => {
    closed = true;
    for (const w of waiters.splice(0)) w("");
  });
  return {
    ask(question) {
      process.stderr.write(question);
      const queued = queue.shift();
      if (queued !== undefined) return Promise.resolve(queued);
      if (closed) return Promise.resolve("");
      return new Promise<string>((resolveLine) => waiters.push(resolveLine));
    },
    close() {
      rl.close();
    },
  };
}
