// Orquesta una corrida: usuario → login → cuentas/enlaces → movimientos → plan → (commit).
// El `userId` sale únicamente de --email (findUserIdByEmail); este script no usa requireUser().
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { addDays } from "../../../src/lib/periods.ts";
import { formatIsoDmy, nameKey } from "../../../src/lib/import.ts";
import {
  bankSyncSource,
  importSourcesForProvider,
} from "../../../src/lib/transaction-source.ts";
import type { CommonArgs } from "./args.ts";
import { buildCategorizer, parseRules, UNCATEGORIZED_CATEGORY_NAME } from "./categorize.ts";
import type { SyncRule } from "./categorize.ts";
import {
  balanceDiffFingerprints,
  planBalanceSnapshots,
  readProviderBalances,
  renderBalanceSnapshots,
} from "./balances.ts";
import { persistAndCompareBalances } from "./balances-repo.ts";
import { commitPlan } from "./commit.ts";
import { persistReviewsSafely } from "./reviews.ts";
import { REVIEWS_PATH } from "../../../src/lib/sync-reviews.ts";
import { createCapture } from "./capture.ts";
import { runPostSyncSuggestions } from "../../categorize-suggest/core/hook.ts";
import { createDiagnostics } from "./diagnostics.ts";
import { createProviderContext } from "./context.ts";
import { connectScriptDb, describeDatabase, scriptDatabaseUrl } from "./db.ts";
import { planSync, windowTxsRange } from "./engine.ts";
import { findMissingLinked, missingLinkedWarning } from "./expected.ts";
import type { LinkedAccount } from "./engine.ts";
import { BankSyncError, markReported } from "./errors.ts";
import { EMPTY_COUNTS, summarizePlan } from "./events.ts";
import type { BankSyncEvent, RunSummary } from "./events.ts";
import { DEFAULT_FX_BANDS, FX_HISTORY_DAYS } from "./fx.ts";
import type { FxBands } from "./fx.ts";
import { promptAccountLinks } from "./link.ts";
import type { CurrentLink } from "./link.ts";
import { createLogger, writeOut } from "./logger.ts";
import { resolveParams } from "./params.ts";
import { createLineReader, promptHidden } from "./prompt.ts";
import type {
  BankProvider,
  ExternalAccount,
  ExternalMovement,
  ProviderId,
} from "./provider.ts";
import {
  renderPlanTable,
  renderProviderNotes,
  renderReviews,
  renderElsewhereSkips,
  renderSiblingSkips,
  renderSummary,
  renderUncategorizedHint,
  renderUnlinked,
} from "./render.ts";
import {
  createAccountWithLink,
  findExistingExternalKeys,
  findLastImportedDate,
  findUserIdByEmail,
  listAccountLinks,
  listAllUserAccountLinks,
  listCategoryHistory,
  listFxHistory,
  listUserAccounts,
  listUserCategories,
  listWindowTransactions,
  upsertAccountLink,
} from "./repo.ts";
import type { AccountLinkRow } from "./repo.ts";
import { createSecretScrubber } from "./secrets.ts";
import type { SecretScrubber } from "./secrets.ts";
import { suggestAccount } from "./text.ts";
import { sinceLastImportRange } from "./window.ts";

export type RunOptions = {
  providerId: ProviderId;
  common: CommonArgs;
  providerValues: Record<string, string | undefined>;
  repoRoot: string;
  today: string;
};

const EXTERNAL_KINDS = ["checking", "savings", "credit_card", "wallet"];
const LONG_DIGITS_ONCE = /\b\d{9,19}\b/; // el ref se guarda en la base: sin números de cuenta completos

function validateExternalAccounts(list: ExternalAccount[]): void {
  const refs = new Set<string>();
  for (const a of list) {
    let problem: string | null = null;
    if (!a.ref || a.ref.length > 64) problem = "ref vacío o de más de 64 caracteres";
    else if (LONG_DIGITS_ONCE.test(a.ref)) problem = "el ref contiene un número largo (¿número de cuenta completo?)";
    else if (refs.has(a.ref)) problem = "ref repetido";
    else if (!/^[A-Z]{3}$/.test(a.currency)) problem = "moneda inválida";
    else if (!EXTERNAL_KINDS.includes(a.kind)) problem = "tipo de cuenta inválido";
    if (problem) {
      throw new BankSyncError("provider", `El proveedor devolvió una cuenta inválida (${problem}).`);
    }
    refs.add(a.ref);
  }
}

type Classified = { external: ExternalAccount; link: AccountLinkRow | null; reason: string | null };

function classify(externals: ExternalAccount[], links: AccountLinkRow[]): Classified[] {
  return externals.map((external) => {
    const link = links.find((l) => l.externalRef === external.ref) ?? null;
    if (!link) return { external, link: null, reason: "sin enlace" };
    if (link.archived) return { external, link: null, reason: "la cuenta enlazada está archivada" };
    if (link.currency !== external.currency) {
      return {
        external,
        link: null,
        reason: `la cuenta enlazada es de otra moneda (${link.currency})`,
      };
    }
    return { external, link, reason: null };
  });
}

export async function runSync(
  opts: RunOptions,
  provider: BankProvider,
  deps?: { env?: NodeJS.ProcessEnv; scrubber?: SecretScrubber; emit?: (e: BankSyncEvent) => void },
): Promise<RunSummary> {
  const env = deps?.env ?? process.env;
  const scrubber = deps?.scrubber ?? createSecretScrubber();
  const log = createLogger(scrubber, { debug: env.BANK_SYNC_DEBUG === "1" });
  const { common } = opts;
  let range = common.range;
  const out = (text: string) => {
    if (text) writeOut(scrubber, text);
  };

  const url = scriptDatabaseUrl(env);
  log.info(`Base de datos: ${describeDatabase(url)}`);
  const { db, close } = connectScriptDb(url);

  const readerRef: { current: ReturnType<typeof createLineReader> | null } = { current: null };
  const getReader = () => (readerRef.current ??= createLineReader());
  let dispose: ((o: { success: boolean }) => Promise<void>) | null = null;
  let created: ReturnType<typeof createProviderContext> | null = null;
  let success = false;
  try {
    // Usuario primero: antes de tocar el banco o pedir la clave.
    const userId = await findUserIdByEmail(db, common.email);
    if (!userId) {
      throw new BankSyncError(
        "user_not_found",
        `No existe un usuario de moneytor con el email ${common.email}. Entra una vez a la app con ese email de Google y vuelve a intentar. No se escribió nada.`,
      );
    }

    // Ventana por defecto del proveedor (p. ej. desde el último movimiento importado).
    if (provider.defaultWindow === "since-last-import") {
      let last: string | null = null;
      if (!common.fromExplicit) {
        const active = (await listAccountLinks(db, userId, opts.providerId)).filter(
          (l) => !l.archived,
        );
        last = await findLastImportedDate(
          db,
          userId,
          active.map((l) => l.accountId),
          [bankSyncSource(opts.providerId), ...importSourcesForProvider(opts.providerId)],
        );
      }
      const w = sinceLastImportRange({
        range: common.range,
        fromExplicit: common.fromExplicit,
        lastImported: last,
      });
      range = w.range;
      log.info(`Ventana: ${formatIsoDmy(range.from)} a ${formatIsoDmy(range.to)} (${w.reason}).`);
    }

    const creds = await resolveParams(provider.params, opts.providerValues, {
      env,
      scrubber,
      log,
      promptHidden,
      promptText: (q) => getReader().ask(q),
    });

    const capture = createCapture({
      dir: common.capture,
      providerId: opts.providerId,
      scrubber,
      log,
    });
    const diagnostics = createDiagnostics({
      root: opts.repoRoot,
      providerId: opts.providerId,
      scrubber,
      log,
    });
    created = createProviderContext({
      providerId: opts.providerId,
      range,
      headful: common.headful,
      connect: common.connect,
      launchChrome: common.launchChrome,
      includePending: common.includePending,
      saveSession: common.saveSession,
      repoRoot: opts.repoRoot,
      log,
      capture,
      diagnostics,
      scrubber,
      emit: deps?.emit,
      promptHidden: process.stdin.isTTY && !common.jsonEvents ? promptHidden : undefined,
      promptText: process.stdin.isTTY && !common.jsonEvents ? (q) => getReader().ask(q) : undefined,
    });
    const { ctx } = created;
    dispose = created.dispose;

    log.info(`Entrando a ${provider.label}…`);
    await provider.login(ctx, creds);
    await created.persistSession();
    const externals = await provider.listAccounts(ctx);
    validateExternalAccounts(externals);

    let accounts = await listUserAccounts(db, userId);
    let links = await listAccountLinks(db, userId, opts.providerId);
    let classified = classify(externals, links);

    const askAll = common.relink;
    const toAsk = askAll ? classified : common.link ? classified.filter((c) => !c.link) : [];
    if (toAsk.length > 0) {
      const allLinks = await listAllUserAccountLinks(db, userId);
      const current = new Map<string, CurrentLink>();
      for (const c of toAsk) {
        const row = links.find((l) => l.externalRef === c.external.ref);
        if (!row) continue;
        current.set(c.external.ref, {
          accountId: row.accountId,
          accountName: row.accountName,
          note: row.archived
            ? "archivada"
            : row.currency !== c.external.currency
              ? "otra moneda"
              : null,
        });
      }
      const decisions = await promptAccountLinks({
        providerId: opts.providerId,
        externals: toAsk.map((c) => c.external),
        current,
        accounts,
        links: allLinks,
        ask: (q) => getReader().ask(q),
        log,
      });
      for (const d of decisions) {
        if (d.kind === "link") {
          const ok = await upsertAccountLink(db, userId, opts.providerId, d.externalRef, d.accountId);
          if (!ok) {
            log.warn(`No se pudo enlazar «${d.externalRef}»: la cuenta ya no está disponible.`);
          }
        } else {
          await createAccountWithLink(db, userId, opts.providerId, d.externalRef, d.input);
          log.info(`Cuenta «${d.input.name}» creada en moneytor y enlazada.`);
        }
      }
      if (decisions.length > 0) {
        accounts = await listUserAccounts(db, userId);
        links = await listAccountLinks(db, userId, opts.providerId);
        classified = classify(externals, links);
      }
    }

    const providerWarnings = (): string[] => [...(provider.warnings?.() ?? [])];
    const unlinkedAccounts = classified.filter((c) => !c.link).length;
    // Enlazadas que el banco no listó hoy: se avisa fuerte y la corrida termina como parcial.
    const missing = findMissingLinked(externals, links);
    const missingLinked = missing.map((m) => m.accountName);
    for (const m of missing) log.warn(missingLinkedWarning(m));
    // Cuentas de moneytor ya enlazadas a otra cuenta de ESTE proveedor: no se sugieren.
    const takenAccountIds = new Set(
      classified.flatMap((c) => (c.link ? [c.link.accountId] : [])),
    );
    out(
      renderUnlinked(
        classified
          .filter((c) => !c.link)
          .map((c) => ({
            external: c.external,
            reason: c.reason ?? "sin enlace",
            suggestion: suggestAccount(c.external, accounts, { takenAccountIds })?.name ?? null,
          })),
      ),
    );

    const linked: LinkedAccount[] = [];
    for (const c of classified) {
      if (!c.link) continue;
      linked.push({
        externalRef: c.external.ref,
        accountId: c.link.accountId,
        accountName: c.link.accountName,
        currency: c.link.currency,
        external: c.external,
      });
    }
    if (linked.length === 0) {
      log.info("No hay cuentas enlazadas: no hay nada que sincronizar. Usa --link (o --relink).");
      await dispose({ success: true });
      success = true;
      return {
        committed: common.commit,
        counts: EMPTY_COUNTS,
        written: null,
        reviewFingerprints: [],
        unlinkedAccounts,
        missingLinked,
        warnings: providerWarnings(),
      };
    }

    const items: { account: LinkedAccount; movement: ExternalMovement }[] = [];
    for (let i = 0; i < linked.length; i++) {
      if (i > 0 && provider.usesBrowser) await ctx.humanPause();
      const movements = await provider.fetchMovements(ctx, linked[i].external, range);
      for (const movement of movements) items.push({ account: linked[i], movement });
    }
    const balancePlan = planBalanceSnapshots({
      balances: readProviderBalances(provider, (m) => log.warn(m)),
      linked,
      range,
      today: opts.today,
    });
    for (const s of balancePlan.skipped) log.warn(s);
    // Cerrar el navegador antes de leer la base.
    await dispose({ success: true });

    const rulesPath = join(opts.repoRoot, "scripts/bank-sync/rules.json");
    const hasRules = existsSync(rulesPath);
    let rules: SyncRule[] = [];
    let fx: FxBands = DEFAULT_FX_BANDS;
    if (hasRules) {
      const parsed = parseRules(readFileSync(rulesPath, "utf8"));
      if (!parsed.ok) {
        throw new BankSyncError("config", `${parsed.error} en scripts/bank-sync/rules.json`);
      }
      rules = parsed.rules;
      fx = parsed.fx;
    } else {
      log.info("Sin reglas locales (copia scripts/bank-sync/rules.example.json a rules.json).");
    }

    const win = windowTxsRange(range);
    const [categories, history, existingKeys, windowTxs, fxHistory] = await Promise.all([
      listUserCategories(db, userId),
      listCategoryHistory(db, userId),
      findExistingExternalKeys(
        db,
        userId,
        linked.map((l) => l.accountId),
        items.map((i) => i.movement.externalId).filter((id) => typeof id === "string" && id !== ""),
      ),
      listWindowTransactions(db, userId, win.from, win.to),
      listFxHistory(db, userId, addDays(range.to, -FX_HISTORY_DAYS), range.to),
    ]);

    const categorizer = buildCategorizer({ categories, history, rules });
    const plan = planSync({
      range,
      includePending: common.includePending,
      items,
      existingExternalKeys: existingKeys,
      windowTxs,
      fx,
      fxHistory,
      providerLabel: provider.label,
      providerId: opts.providerId,
      siblingSources: importSourcesForProvider(opts.providerId),
      sameSource: provider.fuzzySameSourceDedupe ? bankSyncSource(opts.providerId) : undefined,
      categorize: (type, description) => categorizer.categorize(type, description),
    });
    for (const w of categorizer.warnings) log.warn(w);

    const neededFallback = new Set(
      plan.creates.filter((c) => c.category.via === "respaldo").map((c) => c.type),
    );
    for (const kind of neededFallback) {
      const archived = categories.find(
        (c) =>
          c.archived &&
          c.kind === kind &&
          nameKey(c.name) === nameKey(UNCATEGORIZED_CATEGORY_NAME),
      );
      if (archived) {
        log.warn(
          `La categoría «${UNCATEGORIZED_CATEGORY_NAME}» de ${kind === "expense" ? "gasto" : "ingreso"} está archivada. Restáurala en /categorias antes de usar --commit.`,
        );
      }
    }

    out(renderPlanTable(plan));
    out(renderReviews(plan));
    out(renderProviderNotes(provider.label, provider.notes?.() ?? []));
    out(renderSiblingSkips(plan));
    out(renderElsewhereSkips(plan));
    out(renderSummary(plan.counts, false));
    const uncategorized = plan.creates.filter((c) => c.category.via === "respaldo").length;
    out(renderUncategorizedHint(uncategorized, { hasRules, committed: false }));
    // #94: propuestas de categoría con Codex; nunca lanza ni altera el resultado de la corrida.
    const suggest = () =>
      runPostSyncSuggestions({
        db,
        userId,
        commit: common.commit,
        noSuggest: common.noSuggest,
        env,
        plan,
        categories,
        history,
        out,
      });
    for (const m of missing) out(`AVISO: ${missingLinkedWarning(m)}`);
    for (const w of providerWarnings()) out(`AVISO: ${w}`);

    if (!common.commit) {
      await suggest();
      out(renderBalanceSnapshots(balancePlan.snapshots, { compared: false }));
      out("Ensayo (dry-run): no se escribió nada. Agrega --commit para escribir.");
      success = true;
      return {
        committed: false,
        counts: plan.counts,
        written: null,
        reviewFingerprints: summarizePlan(opts.providerId, plan),
        unlinkedAccounts,
        missingLinked,
        warnings: providerWarnings(),
      };
    }

    const result = await commitPlan(db, userId, opts.providerId, range, plan);
    const reviewWarnings: string[] = [];
    const reviews = await persistReviewsSafely(db, userId, opts.providerId, plan, (m) => {
      log.warn(m);
      reviewWarnings.push(m);
    });
    if (result.importId) {
      const extras: string[] = [];
      if (result.linked > 0) extras.push("los movimientos enlazados conservan su enlace");
      if (result.converted === 1) {
        extras.push("el movimiento convertido en transferencia vuelve a ser gasto o ingreso");
      } else if (result.converted > 1) {
        extras.push(
          `los ${result.converted} movimientos convertidos en transferencia vuelven a ser gasto o ingreso`,
        );
      }
      out(
        `Importación «bank-sync:${opts.providerId} ${range.from}..${range.to}» creada. Para deshacer: /movimientos/importar → Deshacer importación${extras.length > 0 ? ` (${extras.join("; ")})` : ""}.`,
      );
    } else if (result.linked === 0) {
      out("Nada que escribir.");
    } else {
      out("Movimientos enlazados (no se creó importación; no hay nada que deshacer).");
    }
    if (result.importId !== null || result.linked > 0) {
      out(renderSiblingSkips(plan));
      out(renderElsewhereSkips(plan));
      out(renderSummary(plan.counts, true));
      out(renderUncategorizedHint(uncategorized, { hasRules, committed: true }));
    }
    if (result.categoriesCreated > 0) out(`Se creó la categoría «${UNCATEGORIZED_CATEGORY_NAME}».`);
    if (result.created > 0) await suggest();
    let balanceDiffs: string[] = [];
    try {
      const compared = await persistAndCompareBalances(db, userId, opts.providerId, balancePlan.snapshots);
      out(renderBalanceSnapshots(compared, { compared: true }));
      balanceDiffs = balanceDiffFingerprints(opts.providerId, compared);
    } catch (e) {
      log.warn(`No se pudieron guardar los saldos del banco: ${e instanceof Error ? e.message : String(e)}`);
    }
    for (const m of missing) out(`AVISO: ${missingLinkedWarning(m)}`);
    for (const w of providerWarnings()) out(`AVISO: ${w}`);
    if (reviews && reviews.open > 0) {
      out(`Por revisar en la app: ${reviews.open} (Movimientos → Por revisar, ${REVIEWS_PATH}).`);
    }
    success = true;
    return {
      committed: true,
      counts: plan.counts,
      written:
        result.importId !== null || result.linked > 0
          ? {
              importCreated: result.importId !== null,
              created: result.created,
              linked: result.linked,
              transfers: result.transfers,
              converted: result.converted,
            }
          : null,
      reviewFingerprints: summarizePlan(opts.providerId, plan),
      unlinkedAccounts,
      missingLinked,
      warnings: [...providerWarnings(), ...reviewWarnings],
      openReviews: reviews?.open ?? null,
      balanceDiffs,
    };
  } catch (e) {
    if (created?.isBrowserOpen()) {
      log.error(e instanceof Error ? e.message : String(e));
      log.info(
        common.connect
          ? "Cerrando la pestaña del script (tu Chrome sigue abierto)…"
          : common.launchChrome
            ? "Cerrando el Chrome que abrió el script…"
            : "Cerrando el navegador…",
      );
      markReported(e);
    }
    throw e;
  } finally {
    try {
      if (dispose) await dispose({ success });
    } finally {
      readerRef.current?.close();
      await close();
    }
  }
}
