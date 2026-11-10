// Entrada: pnpm receipts-sync <auth|mercadona> [--email <email>] [opciones]  (ver docs/receipts.md, Uso)
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { formatIsoDmy } from "../../src/lib/import.ts";
import { APP_TIME_ZONE, todayInTimeZone } from "../../src/lib/periods.ts";
import { getReceiptFormat } from "../../src/lib/receipt-formats/index.ts";
import { connectScriptDb, describeDatabase, scriptDatabaseUrl } from "../bank-sync/core/db.ts";
import type { ScriptDb } from "../bank-sync/core/db.ts";
import { BankSyncError, exitCodeFor } from "../bank-sync/core/errors.ts";
import { acquireLock, releaseLock } from "../bank-sync/core/lock.ts";
import { findUserIdByEmail } from "../bank-sync/core/repo.ts";
import { createRedactor } from "../bank-sync/core/sanitize.ts";
import { buildHelp, parseCli, resolveSince } from "./core/args.ts";
import type { ReceiptsCli } from "./core/args.ts";
import { createGmailSource } from "./core/gmail.ts";
import { readRefreshToken, saveRefreshToken } from "./core/keychain.ts";
import { startLoopback } from "./core/loopback.ts";
import {
  buildAuthUrl,
  createPkce,
  exchangeCode,
  readOAuthClient,
  refreshAccessToken,
} from "./core/oauth.ts";
import { pdfToRows } from "./core/pdf.ts";
import { externalIdsToCheck, planReceipts } from "./core/plan.ts";
import type { ReceiptOutcome } from "./core/plan.ts";
import { renderSummary, renderTable } from "./core/render.ts";
import { findExistingExternalIds, findLatestPurchasedOn } from "./core/repo.ts";
import { createReceiptsRunner, openUrl } from "./core/system.ts";

type Redactor = ReturnType<typeof createRedactor>;

async function runAuth(redactor: Redactor): Promise<number> {
  const client = readOAuthClient(process.env);
  redactor.addSecret(client.clientSecret);
  const runner = createReceiptsRunner();
  const pkce = createPkce();
  const lb = await startLoopback();
  try {
    const url = buildAuthUrl({
      clientId: client.clientId,
      redirectUri: lb.redirectUri,
      challenge: pkce.challenge,
      state: pkce.state,
    });
    process.stderr.write(
      `Abriendo el navegador para autorizar Gmail (solo lectura). Si no se abre, visita:\n${url}\n`,
    );
    openUrl(url);
    const code = await lb.waitForCallback(pkce.state);
    redactor.addSecret(code);
    const { refreshToken, accessToken } = await exchangeCode(fetch, {
      ...client,
      code,
      verifier: pkce.verifier,
      redirectUri: lb.redirectUri,
    });
    redactor.addSecret(refreshToken, accessToken);
    await saveRefreshToken(runner, refreshToken);
    process.stderr.write("Autorización guardada en el Llavero (moneytor.receipts-sync.gmail).\n");
    return 0;
  } finally {
    lb.close();
  }
}

async function runMercadona(
  parsed: Extract<ReceiptsCli, { kind: "run" }>,
  today: string,
  redactor: Redactor,
): Promise<number> {
  redactor.allow(parsed.email);
  const { merchant, until } = parsed;
  const lockFile = join(process.cwd(), ".bank-sync", "receipts-sync.lock");
  const token = randomUUID();
  const lock = acquireLock(lockFile, {
    pid: process.pid,
    token,
    owner: "manual",
    startedAt: new Date().toISOString(),
  });
  if (!lock.ok) {
    throw new BankSyncError(
      "locked",
      `Hay otra corrida de receipts-sync en curso (pid ${lock.holder.pid}). Si no hay ninguna, borra .bank-sync/receipts-sync.lock.`,
    );
  }
  let close: (() => Promise<void>) | null = null;
  try {
    const refreshToken = await readRefreshToken(createReceiptsRunner());
    redactor.addSecret(refreshToken);
    const client = readOAuthClient(process.env);
    redactor.addSecret(client.clientSecret);
    const accessToken = await refreshAccessToken(fetch, { ...client, refreshToken });
    redactor.addSecret(accessToken);

    const dbUrl = scriptDatabaseUrl(process.env);
    process.stderr.write(`Base de datos: ${describeDatabase(dbUrl)}\n`);
    const conn: { db: ScriptDb; close: () => Promise<void> } = connectScriptDb(dbUrl);
    close = conn.close;
    const { db } = conn;

    const userId = await findUserIdByEmail(db, parsed.email);
    if (userId === null) {
      throw new BankSyncError("user_not_found", "No existe un usuario de moneytor con ese email.");
    }
    const latest = parsed.since ? null : await findLatestPurchasedOn(db, userId, merchant);
    const since = resolveSince({ since: parsed.since, until, latest, today });
    const format = getReceiptFormat(merchant);
    process.stderr.write(
      `Buscando tickets de ${format.label} del ${formatIsoDmy(since)} al ${formatIsoDmy(until)}…\n`,
    );

    const source = createGmailSource({
      accessToken,
      fetch,
      log: (l) => process.stderr.write(`${redactor.text(l)}\n`),
    });
    const { attachments, messages, skipped } = await source.listReceipts({ merchant, since, until });

    const outcomes: ReceiptOutcome[] = [];
    for (const a of attachments) {
      let rows;
      try {
        rows = await pdfToRows(a.bytes);
      } catch {
        outcomes.push({ kind: "failed", sourceId: a.sourceId, receivedAt: a.receivedAt, errors: ["PDF ilegible."] });
        continue;
      }
      const r = format.parse(rows, today);
      outcomes.push(
        r.ok
          ? { kind: "parsed", sourceId: a.sourceId, receivedAt: a.receivedAt, receipt: r.receipt }
          : { kind: "failed", sourceId: a.sourceId, receivedAt: a.receivedAt, errors: r.errors },
      );
    }

    const existing = await findExistingExternalIds(db, userId, merchant, externalIdsToCheck(outcomes));
    const { rows, counts } = planReceipts(outcomes, existing, (iso) =>
      todayInTimeZone(APP_TIME_ZONE, new Date(iso)),
    );
    process.stdout.write(`${redactor.text(renderTable(rows))}\n\n`);
    process.stdout.write(
      `${redactor.text(renderSummary({ counts, messages, skipped, since, until }))}\n`,
    );
    return 0;
  } finally {
    releaseLock(lockFile, token);
    if (close) await close();
  }
}

async function main(argv: string[], redactor: Redactor): Promise<number> {
  const cwd = process.cwd();
  if (!existsSync(join(cwd, "scripts/receipts-sync/cli.ts"))) {
    process.stderr.write("Error: ejecuta `pnpm receipts-sync` desde la raíz del repo.\n");
    return 2;
  }
  if (existsSync(join(cwd, ".env.local"))) {
    try {
      process.loadEnvFile(join(cwd, ".env.local"));
    } catch {
      // Si no se puede leer, se usan las variables del entorno.
    }
  }
  const today = todayInTimeZone();
  const parsed = parseCli(argv, today);
  if (parsed.kind === "help") {
    process.stdout.write(buildHelp());
    return 0;
  }
  if (parsed.kind === "auth") return runAuth(redactor);
  return runMercadona(parsed, today, redactor);
}

const redactor = createRedactor();
main(process.argv.slice(2), redactor)
  .then((code) => {
    process.exitCode = code;
  })
  .catch((e: unknown) => {
    const debug = process.env.RECEIPTS_SYNC_DEBUG === "1";
    if (e instanceof BankSyncError) {
      const msg = redactor.text(e.message);
      process.stderr.write(
        e.code === "usage" ? `Error: ${msg}\nUsa --help para ver las opciones.\n` : `Error: ${msg}\n`,
      );
      process.exitCode = exitCodeFor(e);
      return;
    }
    const msg = redactor.text(e instanceof Error ? e.message : String(e));
    process.stderr.write(`Error inesperado: ${msg}\n`);
    if (debug && e instanceof Error && e.stack) process.stderr.write(`${redactor.text(e.stack)}\n`);
    process.exitCode = exitCodeFor(e);
  });
