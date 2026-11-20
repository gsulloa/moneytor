// Entrada: pnpm exec tsx scripts/categorize-measure/cli.ts (--email <email> | --fixture <ruta.json>)
// Solo lectura: mide cobertura y precisión del historial con merchantKey (antes) y merchantName (después).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { connectScriptDb, describeDatabase, scriptDatabaseUrl } from "../bank-sync/core/db.ts";
import { BankSyncError, exitCodeFor } from "../bank-sync/core/errors.ts";
import { createLogger, writeOut } from "../bank-sync/core/logger.ts";
import { findUserIdByEmail, listCategoryHistory, listUserCategories } from "../bank-sync/core/repo.ts";
import { createSecretScrubber } from "../bank-sync/core/secrets.ts";
import type { SecretScrubber } from "../bank-sync/core/secrets.ts";
import type { CategoryRef, HistoryRow } from "../../src/lib/sync-engine/categorize.ts";
import { merchantKey, merchantName } from "../../src/lib/sync-engine/text.ts";
import { measureHistory, type MeasureResult } from "./core/measure.ts";

const HELP = `Uso: pnpm exec tsx scripts/categorize-measure/cli.ts (--email <email> | --fixture <ruta.json>)

Mide, con leave-one-out sobre el historial, cuántos movimientos se categorizan por comercio
(cobertura) y cuántos aciertan (precisión), antes (merchantKey) y después (merchantName).
Solo lectura: no escribe nada.

  --email <email>     Usuario de moneytor (lee la base de .env.local).
  --fixture <ruta>    JSON { categories, history } con datos inventados; no usa la base.
  -h, --help          Muestra esta ayuda.
`;

const fixtureSchema = z.object({
  categories: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      kind: z.enum(["income", "expense"]),
      archived: z.boolean(),
    }),
  ),
  history: z.array(
    z.object({
      note: z.string(),
      type: z.enum(["income", "expense"]),
      categoryId: z.string().min(1),
      count: z.number().int().min(1),
      lastAt: z.string(),
    }),
  ),
});

const pct = new Intl.NumberFormat("es-CL", { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const int = new Intl.NumberFormat("es-CL");

function line(label: string, r: MeasureResult): string {
  return `${label}: ${int.format(r.transactions)} movimientos, ${int.format(r.merchants)} comercios distintos, cobertura ${pct.format(r.coverage * 100)} %, precisión ${pct.format(r.precision * 100)} %`;
}

async function main(argv: string[], scrubber: SecretScrubber): Promise<number> {
  const cwd = process.cwd();
  if (!existsSync(join(cwd, "scripts/categorize-measure/cli.ts"))) {
    process.stderr.write("Error: ejecuta el script desde la raíz del repo.\n");
    return 2;
  }
  let values: { email?: string; fixture?: string; help?: boolean };
  try {
    values = parseArgs({
      args: argv,
      strict: true,
      options: {
        email: { type: "string" },
        fixture: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    }).values;
  } catch (e) {
    throw new BankSyncError("usage", e instanceof Error ? e.message : String(e));
  }
  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if ((values.email === undefined) === (values.fixture === undefined)) {
    throw new BankSyncError("usage", "Indica exactamente uno: --email <email> o --fixture <ruta>.");
  }

  let categories: CategoryRef[];
  let history: HistoryRow[];
  if (values.fixture !== undefined) {
    let json: unknown;
    try {
      json = JSON.parse(readFileSync(values.fixture, "utf8"));
    } catch (e) {
      throw new BankSyncError("config", `No se pudo leer el fixture: ${e instanceof Error ? e.message : String(e)}`);
    }
    const parsed = fixtureSchema.safeParse(json);
    if (!parsed.success) throw new BankSyncError("config", `Fixture inválido: ${parsed.error.message}`);
    ({ categories, history } = parsed.data);
  } else {
    if (existsSync(join(cwd, ".env.local"))) {
      try {
        process.loadEnvFile(join(cwd, ".env.local"));
      } catch {
        // Si no se puede leer, se usan las variables del entorno.
      }
    }
    const log = createLogger(scrubber, { debug: process.env.BANK_SYNC_DEBUG === "1" });
    const url = scriptDatabaseUrl(process.env);
    log.info(`Base de datos: ${describeDatabase(url)}`);
    const { db, close } = connectScriptDb(url);
    try {
      const userId = await findUserIdByEmail(db, values.email as string);
      if (!userId) {
        throw new BankSyncError(
          "user_not_found",
          `No existe un usuario de moneytor con el email ${values.email}.`,
        );
      }
      categories = await listUserCategories(db, userId);
      history = await listCategoryHistory(db, userId);
    } finally {
      await close();
    }
  }

  writeOut(scrubber, line("Antes (merchantKey)", measureHistory({ categories, history, keyOf: merchantKey })));
  writeOut(scrubber, line("Después (merchantName)", measureHistory({ categories, history, keyOf: merchantName })));
  writeOut(scrubber, "Solo lectura: no se escribió nada.");
  return 0;
}

const scrubber = createSecretScrubber();
main(process.argv.slice(2), scrubber)
  .then((code) => {
    process.exitCode = code;
  })
  .catch((e: unknown) => {
    const msg = scrubber.text(e instanceof Error ? e.message : String(e));
    if (e instanceof BankSyncError) {
      process.stderr.write(
        e.code === "usage" ? `Error: ${msg}\nUsa --help para ver las opciones.\n` : `Error: ${msg}\n`,
      );
    } else {
      process.stderr.write(`Error inesperado: ${msg}\n`);
    }
    process.exitCode = exitCodeFor(e);
  });
