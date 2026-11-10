// Servidor HTTP en 127.0.0.1 que espera el `code` del callback de Google. Efectos; sin tests.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { BankSyncError } from "../../bank-sync/core/errors.ts";
import { parseCallback } from "./oauth.ts";

export const AUTH_TIMEOUT_MS = 5 * 60_000;

function page(message: string): string {
  return `<!doctype html><meta charset="utf-8"><title>moneytor</title><p>${message}</p>`;
}

export async function startLoopback(): Promise<{
  redirectUri: string;
  waitForCallback(expectedState: string): Promise<string>;
  close(): void;
}> {
  let handler: ((url: URL) => { status: number; html: string } | null) | null = null;
  const server = createServer((req, res) => {
    const base = "http://127.0.0.1";
    let url: URL;
    try {
      url = new URL(req.url ?? "/", base);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (req.method !== "GET" || url.pathname !== "/" || handler === null) {
      res.writeHead(404).end();
      return;
    }
    const out = handler(url);
    if (out === null) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(out.status, { "content-type": "text/html; charset=utf-8" }).end(out.html);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  const redirectUri = `http://127.0.0.1:${port}`;
  let timer: NodeJS.Timeout | null = null;
  const close = () => {
    if (timer) clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  };

  return {
    redirectUri,
    close,
    waitForCallback(expectedState) {
      return new Promise<string>((resolve, reject) => {
        timer = setTimeout(() => {
          reject(new BankSyncError("auth", "Tiempo agotado esperando la autorización (5 min)."));
        }, AUTH_TIMEOUT_MS);
        handler = (url) => {
          const r = parseCallback(url.pathname + url.search, expectedState);
          if (r.ok) {
            resolve(r.code);
            return { status: 200, html: page("Autorización completada. Ya puedes cerrar esta pestaña.") };
          }
          if (r.fatal) {
            reject(new BankSyncError("auth", `No se pudo autorizar: ${r.error}`));
            return { status: 400, html: page(`No se pudo autorizar: ${r.error}`) };
          }
          // Petición ajena o sin state válido: se responde 400 y se sigue esperando el callback real.
          return {
            status: 400,
            html: page("Solicitud no válida. Vuelve a la pestaña de autorización de Google."),
          };
        };
      });
    },
  };
}
