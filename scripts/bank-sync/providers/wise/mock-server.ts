// Servidor local de fixtures de Wise, SOLO para la corrida manual (no lo usa `pnpm test`).
//   WISE_MOCK_SCA=1 WISE_MOCK_PUBLIC_KEY=/ruta/public.pem pnpm exec tsx scripts/bank-sync/providers/wise/mock-server.ts
// Lee las fixtures con ruta relativa al cwd (raíz del repo). Solo escucha en 127.0.0.1.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createPublicKey, verify } from "node:crypto";

const FIXTURES = "scripts/bank-sync/providers/wise/fixtures";
const PORT = Number(process.env.WISE_MOCK_PORT ?? 4010);
const SCA = process.env.WISE_MOCK_SCA === "1";
const publicKeyPath = process.env.WISE_MOCK_PUBLIC_KEY;

function main(): void {
  const publicKey = publicKeyPath ? createPublicKey(readFileSync(publicKeyPath, "utf8")) : null;
  const issued = new Set<string>();
  let counter = 0;

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
      console.log(`${req.method} ${url.pathname} ${status}`);
    };
    if (!/^Bearer .+/.test(req.headers.authorization ?? "")) return send(401, {});
    const file = (name: string) => JSON.parse(readFileSync(`${FIXTURES}/${name}`, "utf8"));
    if (url.pathname === "/v2/profiles") return send(200, file("profiles.json"));
    if (/^\/v4\/profiles\/\d+\/balances$/.test(url.pathname)) return send(200, file("balances.json"));
    if (/^\/v1\/profiles\/\d+\/balance-statements\/\d+\/statement\.json$/.test(url.pathname)) {
      if (SCA) {
        const sig = req.headers["x-signature"];
        const ott = req.headers["x-2fa-approval"];
        if (typeof sig !== "string" || typeof ott !== "string" || !sig) {
          const fresh = `mock-ott-${++counter}`;
          issued.add(fresh);
          return send(403, {}, { "x-2fa-approval": fresh });
        }
        const valid = publicKey
          ? verify("sha256", Buffer.from(ott, "ascii"), publicKey, Buffer.from(sig, "base64"))
          : issued.has(ott);
        if (!valid) return send(403, {});
      }
      const cur = (url.searchParams.get("currency") ?? "").toLowerCase();
      try {
        return send(200, file(`statement-${cur}.json`));
      } catch {
        return send(404, {});
      }
    }
    return send(404, {});
  });
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`Mock de Wise en http://127.0.0.1:${PORT} (SCA ${SCA ? "activada" : "desactivada"})`);
  });
}

try {
  main();
} catch (e) {
  console.error(e instanceof Error ? e.message : "error");
  process.exit(1);
}
