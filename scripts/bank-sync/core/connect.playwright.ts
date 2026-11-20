// Test manual OPCIONAL (no lo corre `pnpm test`). Requiere Chromium en `~/.bank-sync/ms-playwright`.
// Correr con `pnpm test:connect`. Sin red.
// Lanza el Chromium de Playwright como proceso externo (imita un Chrome del usuario con depuración
// remota) y verifica que connectBrowser lo deja vivo y solo cierra su propia pestaña.
import "./browsers-env.ts"; // primero: fija PLAYWRIGHT_BROWSERS_PATH (#126)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { connectBrowser } from "./browser.ts";
import { resolveConnectUrl } from "./connect.ts";
import { BankSyncError } from "./errors.ts";
import type { Logger } from "./provider.ts";

const ORIGINAL = "data:text/html,<title>original</title>";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readPort(dir: string): Promise<string> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const text = await readFile(join(dir, "DevToolsActivePort"), "utf8");
      const first = text.split("\n")[0]?.trim();
      if (first) return first;
    } catch {
      // todavía no existe
    }
    await sleep(100);
  }
  throw new Error("Chromium no escribió DevToolsActivePort en 10 s");
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill();
  await Promise.race([exited, sleep(5_000)]);
}

async function main(): Promise<void> {
  const exe = chromium.executablePath();
  if (!existsSync(exe)) {
    console.error(
      `Falta Chromium en ${process.env.PLAYWRIGHT_BROWSERS_PATH}: corre pnpm bank-sync:schedule install o PLAYWRIGHT_BROWSERS_PATH=~/.bank-sync/ms-playwright pnpm exec playwright install chromium`,
    );
    process.exitCode = 1;
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), "bank-sync-connect-"));
  let child: ChildProcess | null = null;
  try {
    child = spawn(
      exe,
      [
        "--headless=new",
        "--remote-debugging-port=0",
        "--remote-debugging-address=127.0.0.1",
        `--user-data-dir=${dir}`,
        "--no-first-run",
        "--no-default-browser-check",
        ORIGINAL,
      ],
      { stdio: "ignore" },
    );
    const url = resolveConnectUrl(await readPort(dir));
    console.log("OK normaliza el puerto a URL");

    const infos: string[] = [];
    const log: Logger = {
      info: (m) => infos.push(m),
      warn: () => {},
      error: () => {},
      debug: () => {},
    };
    // Dar tiempo a que cargue la pestaña original antes de conectar.
    await sleep(500);
    const handle = await connectBrowser({ url, log });
    await handle.session.page.goto("data:text/html,<title>bank-sync</title>");
    assert.equal(handle.session.context.pages().length, 2);
    console.log("OK abre una pestaña propia junto a la original");
    await handle.close({ saveSession: false });

    assert.equal((await fetch(`${url}/json/version`)).ok, true);
    console.log("OK Chrome sigue vivo tras desconectar");

    const list = (await (await fetch(`${url}/json/list`)).json()) as {
      type: string;
      title: string;
    }[];
    assert.deepEqual(
      list.filter((t) => t.type === "page").map((t) => t.title),
      ["original"],
    );
    console.log("OK solo queda la pestaña original");

    const b = await chromium.connectOverCDP(url, { noDefaults: true });
    assert.equal(b.contexts()[0]?.pages().length, 1);
    await b.close();
    console.log("OK reconexión ve una sola pestaña");

    const free = await freePort();
    await assert.rejects(
      connectBrowser({ url: `http://127.0.0.1:${free}`, log }),
      (e) =>
        e instanceof BankSyncError && e.code === "config" && e.message.includes("pnpm bank-sync chrome"),
    );
    console.log("OK puerto sin Chrome da el error con instrucciones");
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    if (child) await stop(child);
    await rm(dir, { recursive: true, force: true });
  }
}

void main();
