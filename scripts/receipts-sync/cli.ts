// Entrada: pnpm receipts-sync <auth|mercadona> [--email <email>] [opciones]  (ver docs/receipts.md, Uso)
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { formatIsoDmy } from "../../src/lib/import.ts";
import { APP_TIME_ZONE, addDays, todayInTimeZone } from "../../src/lib/periods.ts";
import {
  RECEIPT_MATCH_WINDOW_DAYS,
  RECEIPT_RELINK_LOOKBACK_DAYS,
  getReceiptFormat,
  linkCounts,
  planReceiptLinks,
} from "../../src/lib/receipt-formats/index.ts";
import type { LinkableReceipt } from "../../src/lib/receipt-formats/index.ts";
import { connectScriptDb, describeDatabase, scriptDatabaseUrl } from "../bank-sync/core/db.ts";
import type { ScriptDb } from "../bank-sync/core/db.ts";
import { BankSyncError, exitCodeFor } from "../bank-sync/core/errors.ts";
import { acquireLock, releaseLock } from "../bank-sync/core/lock.ts";
import { findUserIdByEmail } from "../bank-sync/core/repo.ts";
import { createSecretScrubber } from "../bank-sync/core/secrets.ts";
import type { SecretScrubber } from "../bank-sync/core/secrets.ts";
import { buildHelp, parseCli, resolveSince } from "./core/args.ts";
import type { ReceiptsCli } from "./core/args.ts";
import { commitReceipts } from "./core/commit.ts";
import type { ReceiptCommitResult, ReceiptLinkWrite } from "./core/commit.ts";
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
import { externalIdsToCheck, planReceipts, receiptsToCreate } from "./core/plan.ts";
import type { ReceiptAttachment } from "./core/gmail.ts";
import type { ReceiptOutcome } from "./core/plan.ts";
import {
  renderRelinkTable,
  renderReviewDetails,
  renderSummary,
  renderTable,
} from "./core/render.ts";
import {
  findExistingExternalIds,
  findLatestPurchasedOn,
  findLinkCandidates,
  findUnlinkedReceipts,
} from "./core/repo.ts";
import { createReceiptsRunner, openUrl } from "./core/system.ts";

async function runAuth(scrubber: SecretScrubber): Promise<number> {
  const client = readOAuthClient(process.env);
  scrubber.addSecret(client.clientSecret);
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
    scrubber.addSecret(code);
    const { refreshToken, accessToken } = await exchangeCode(fetch, {
      ...client,
      code,
      verifier: pkce.verifier,
      redirectUri: lb.redirectUri,
    });
    scrubber.addSecret(refreshToken, accessToken);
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
  scrubber: SecretScrubber,
): Promise<number> {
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
    scrubber.addSecret(refreshToken);
    const client = readOAuthClient(process.env);
    scrubber.addSecret(client.clientSecret);
    const accessToken = await refreshAccessToken(fetch, { ...client, refreshToken });
    scrubber.addSecret(accessToken);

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
    if (parsed.commit) {
      process.stderr.write("Modo --commit: se guardarán los tickets nuevos y sus enlaces.\n");
    }
    process.stderr.write(
      `Buscando tickets de ${format.label} del ${formatIsoDmy(since)} al ${formatIsoDmy(until)}…\n`,
    );

    const source = createGmailSource({
      accessToken,
      fetch,
      log: (l) => process.stderr.write(`${scrubber.text(l)}\n`),
    });
    const outcomes: ReceiptOutcome[] = [];
    const onAttachment = async (a: ReceiptAttachment): Promise<void> => {
      let rows;
      try {
        rows = await pdfToRows(a.bytes);
      } catch {
        outcomes.push({ kind: "failed", sourceId: a.sourceId, receivedAt: a.receivedAt, errors: ["PDF ilegible."] });
        return;
      }
      const r = format.parse(rows, today);
      outcomes.push(
        r.ok
          ? { kind: "parsed", sourceId: a.sourceId, receivedAt: a.receivedAt, receipt: r.receipt }
          : { kind: "failed", sourceId: a.sourceId, receivedAt: a.receivedAt, errors: r.errors },
      );
    };
    const { messages, skipped } = await source.listReceipts({ merchant, since, until }, onAttachment);

    const existing = await findExistingExternalIds(db, userId, merchant, externalIdsToCheck(outcomes));
    const { rows, counts } = planReceipts(outcomes, existing, (iso) =>
      todayInTimeZone(APP_TIME_ZONE, new Date(iso)),
    );

    // Enlaces: tickets nuevos + tickets anteriores sin enlace, juntos (detecta candidatos compartidos).
    const creates = receiptsToCreate(outcomes, existing);
    const relink = await findUnlinkedReceipts(
      db,
      userId,
      merchant,
      addDays(today, -RECEIPT_RELINK_LOOKBACK_DAYS),
    );
    const createKeys = new Set(creates.map((r) => r.externalId));
    const toLink: LinkableReceipt[] = [
      ...creates.map((r) => ({
        externalId: r.externalId,
        receiptId: null,
        purchasedOn: r.purchasedOn,
        totalMinor: r.totalMinor,
        currency: r.currency,
        paymentMethod: r.paymentMethod,
      })),
      ...relink.filter((r) => !createKeys.has(r.externalId)),
    ];
    const searchable = toLink.filter((r) => r.paymentMethod !== "cash");
    let candidates: Awaited<ReturnType<typeof findLinkCandidates>> = [];
    if (searchable.length > 0) {
      let min = searchable[0].purchasedOn;
      let max = min;
      for (const r of searchable) {
        if (r.purchasedOn < min) min = r.purchasedOn;
        if (r.purchasedOn > max) max = r.purchasedOn;
      }
      candidates = await findLinkCandidates(
        db,
        userId,
        addDays(min, -RECEIPT_MATCH_WINDOW_DAYS),
        addDays(max, RECEIPT_MATCH_WINDOW_DAYS),
      );
    }
    const decisions = planReceiptLinks(toLink, candidates, format.bankNoteRe);

    process.stdout.write(`${scrubber.text(renderTable(rows, decisions))}\n\n`);
    const reviewDetails = renderReviewDetails(rows);
    if (reviewDetails !== null) process.stdout.write(`${scrubber.text(reviewDetails)}\n\n`);
    const rowKeys = new Set(rows.map((r) => r.externalId));
    const relinkOnly = relink.filter((r) => !rowKeys.has(r.externalId));
    const relinkTable = renderRelinkTable(relinkOnly, decisions);
    if (relinkTable !== null) process.stdout.write(`${scrubber.text(relinkTable)}\n\n`);

    let committed: ReceiptCommitResult | null = null;
    if (parsed.commit) {
      const byKey = new Map(toLink.map((r) => [r.externalId, r]));
      const writes: ReceiptLinkWrite[] = [];
      for (const [externalId, d] of decisions) {
        if (d.kind !== "link") continue;
        writes.push({
          externalId,
          receiptId: byKey.get(externalId)?.receiptId ?? null,
          transactionId: d.tx.id,
          fxRateMicro: d.fxRateMicro,
          txAmountMinor: d.tx.amountMinor,
        });
      }
      committed = await commitReceipts(db, userId, merchant, { since, until }, creates, writes);
    }
    process.stdout.write(
      `${scrubber.text(
        renderSummary({
          counts,
          messages,
          skipped,
          since,
          until,
          links: linkCounts(decisions.values()),
          committed,
        }),
      )}\n`,
    );
    return 0;
  } finally {
    releaseLock(lockFile, token);
    if (close) await close();
  }
}

async function main(argv: string[], scrubber: SecretScrubber): Promise<number> {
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
  if (parsed.kind === "auth") return runAuth(scrubber);
  return runMercadona(parsed, today, scrubber);
}

const scrubber = createSecretScrubber();
main(process.argv.slice(2), scrubber)
  .then((code) => {
    process.exitCode = code;
  })
  .catch((e: unknown) => {
    const debug = process.env.RECEIPTS_SYNC_DEBUG === "1";
    if (e instanceof BankSyncError) {
      const msg = scrubber.text(e.message);
      process.stderr.write(
        e.code === "usage" ? `Error: ${msg}\nUsa --help para ver las opciones.\n` : `Error: ${msg}\n`,
      );
      process.exitCode = exitCodeFor(e);
      return;
    }
    const msg = scrubber.text(e instanceof Error ? e.message : String(e));
    process.stderr.write(`Error inesperado: ${msg}\n`);
    if (debug && e instanceof Error && e.stack) process.stderr.write(`${scrubber.text(e.stack)}\n`);
    process.exitCode = exitCodeFor(e);
  });
