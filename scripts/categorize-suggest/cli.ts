// Entrada: pnpm categorize-suggest --email <email> [--commit] [--limit N] [--redo]
// (ver docs/bank-sync.md, Propuestas de categoría con Codex)
import { existsSync } from "node:fs";
import { join } from "node:path";
import { connectScriptDb, describeDatabase, scriptDatabaseUrl } from "../bank-sync/core/db.ts";
import { BankSyncError, exitCodeFor } from "../bank-sync/core/errors.ts";
import { createLogger, writeOut } from "../bank-sync/core/logger.ts";
import { findUserIdByEmail } from "../bank-sync/core/repo.ts";
import { createRedactor } from "../bank-sync/core/sanitize.ts";
import { buildSuggestHelp, parseSuggestCli } from "./core/args.ts";
import { createCodexRunner } from "./core/codex.ts";
import { renderSuggestionSummary, renderSuggestionTable } from "./core/render.ts";
import { suggestPending } from "./core/suggest.ts";

async function main(argv: string[], redactor: ReturnType<typeof createRedactor>): Promise<number> {
  const cwd = process.cwd();
  if (!existsSync(join(cwd, "scripts/categorize-suggest/cli.ts"))) {
    process.stderr.write("Error: ejecuta `pnpm categorize-suggest` desde la raíz del repo.\n");
    return 2;
  }
  if (existsSync(join(cwd, ".env.local"))) {
    try {
      process.loadEnvFile(join(cwd, ".env.local"));
    } catch {
      // Si no se puede leer, se usan las variables del entorno.
    }
  }
  const parsed = parseSuggestCli(argv);
  if (parsed.kind === "help") {
    process.stdout.write(buildSuggestHelp());
    return 0;
  }
  const { email, commit, limit, redo } = parsed;
  redactor.allow(email);
  const log = createLogger(redactor, { debug: process.env.BANK_SYNC_DEBUG === "1" });
  const url = scriptDatabaseUrl(process.env);
  log.info(`Base de datos: ${describeDatabase(url)}`);
  const { db, close } = connectScriptDb(url);
  try {
    const userId = await findUserIdByEmail(db, email);
    if (!userId) {
      throw new BankSyncError(
        "user_not_found",
        `No existe un usuario de moneytor con el email ${email}. No se escribió nada.`,
      );
    }
    const mask = (s: string) => redactor.text(s);
    const r = await suggestPending(db, userId, {
      limit,
      redo,
      commit,
      runner: createCodexRunner(process.env),
      mask,
    });
    if (r.status === "empty") {
      writeOut(
        redactor,
        redo
          ? "No hay movimientos pendientes."
          : "No hay movimientos pendientes sin propuesta.",
      );
      return 0;
    }
    if (r.status === "failed") {
      writeOut(redactor, `AVISO: No se generaron propuestas: ${r.error} No se escribió nada.`);
      return 1;
    }
    writeOut(redactor, renderSuggestionTable(r.rows, mask));
    writeOut(redactor, renderSuggestionSummary(r, { committed: commit }));
    if (!commit) {
      writeOut(redactor, "Ensayo (dry-run): no se escribió nada. Agrega --commit para escribir.");
    }
    return 0;
  } catch (e) {
    log.error(e instanceof Error ? e.message : String(e));
    return exitCodeFor(e);
  } finally {
    await close();
  }
}

const redactor = createRedactor();
main(process.argv.slice(2), redactor)
  .then((code) => {
    process.exitCode = code;
  })
  .catch((e: unknown) => {
    const msg = redactor.text(e instanceof Error ? e.message : String(e));
    if (e instanceof BankSyncError) {
      process.stderr.write(
        e.code === "usage" ? `Error: ${msg}\nUsa --help para ver las opciones.\n` : `Error: ${msg}\n`,
      );
    } else {
      process.stderr.write(`Error inesperado: ${msg}\n`);
    }
    process.exitCode = exitCodeFor(e);
  });
