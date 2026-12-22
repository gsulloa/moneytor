// Modo navegador de Wise (Playwright). Login manual; los datos salen de la respuesta que la propia
// página recibe de activities/list. No se leen headers, cookies ni tokens: solo URL, status y cuerpo.
import type { Page, Response } from "playwright";
import { todayInTimeZone } from "../../../../src/lib/periods.ts";
import { BankSyncError } from "../../core/errors.ts";
import type {
  BankProvider,
  DateRange,
  ExternalAccount,
  ExternalMovement,
  Logger,
  ProviderBalance,
  ProviderContext,
  ProviderNote,
} from "../../core/provider.ts";
import {
  ACTIVITY_PAGE_SIZE,
  WISE_WEB_ORIGIN,
  allTransactionsUrl,
  collectActivities,
  detailTargets,
  detailUrl,
  diagPathTemplate,
  discoverJars,
  gatewayPathTemplate,
  isLoggedInUrl,
  jarActivitiesUrl,
  jarMembership,
  matchActivitiesUrl,
  matchBalancesUrl,
  mergeActivities,
  parseActivities,
  parseWebBalances,
  parseWiseAmount,
  requestBalanceIds,
  scrubWebCapture,
  webAccounts,
} from "./web-parse.ts";
import type { DetailTarget, WalletAccount, WebBalance, WiseActivity } from "./web-parse.ts";
import { wiseDate } from "./parse.ts";
import { launchpadShape, parseLaunchpadBalances, parseNextData } from "./web-launchpad.ts";
import {
  addDetailResponse,
  classifyDetailUrl,
  detailIdMatches,
  emptyDetailBundle,
  extractHolderNames,
  hasDetailData,
  isProfileUrl,
} from "./web-details.ts";
import type { DetailBundle } from "./web-details.ts";
import { normalizeActivities } from "./web-classify.ts";
import type { WebItem } from "./web-classify.ts";

type ReqBody = { size?: unknown; since?: unknown; until?: unknown };

export type WiseWebDeps = { today?: () => string };

const NAV_TIMEOUT_MS = 60_000;
const LOGIN_CHECK_MS = 20_000;
const LOGIN_WAIT_MS = 300_000;
const LOGIN_WAIT_LAUNCH_MS = 180_000;
const ACTIVITIES_TIMEOUT_MS = 45_000;
const JAR_LIST_TIMEOUT_MS = 45_000;
const BALANCES_TIMEOUT_MS = 30_000;
const DETAIL_TIMEOUT_MS = 45_000;
const DETAIL_RETRIES = 1;
const DETAIL_SETTLE_MS = 10_000;
const DIAG_MAX = 300;

export const WISE_SESSION_EXPIRED =
  "La sesión de Wise expiró. Inicia sesión en Wise en tu Chrome y corre con --connect, o corre con --headful --save-session.";

export const WISE_SESSION_EXPIRED_LAUNCH =
  "La sesión de Wise expiró durante la corrida. Vuelve a correr con --launch-chrome e inicia sesión en la ventana de Chrome que abre el script.";

export function wiseSessionExpiredMessage(launchedChrome: boolean): string {
  return launchedChrome ? WISE_SESSION_EXPIRED_LAUNCH : WISE_SESSION_EXPIRED;
}

/** Mensaje y plazo de la espera de inicio de sesión manual. */
export function wiseLoginWait(launchedChrome: boolean): { message: string; timeoutMs: number } {
  if (launchedChrome) {
    return {
      message:
        "Inicia sesión en Wise en la ventana de Chrome que abrió el script (Google, passkey o contraseña). Si aparece una verificación de Cloudflare, resuélvela tú en esa ventana. El script sigue solo cuando aparezca tu inicio de Wise",
      timeoutMs: LOGIN_WAIT_LAUNCH_MS,
    };
  }
  return {
    message:
      "Inicia sesión en Wise en la ventana del navegador (Google, passkey o contraseña). El script sigue solo cuando aparezca tu inicio de Wise. Usa --save-session para no repetirlo",
    timeoutMs: LOGIN_WAIT_MS,
  };
}

type Phase = "login" | "home" | "activities" | "details";

export type BalancesPage = Pick<Page, "waitForResponse" | "goto" | "url">;

/**
 * Navega a /home y lee la respuesta de balances. Un timeout de la navegación no aborta: si la
 * respuesta llegó se usa; si no, devuelve null y el llamador usa las monedas de los movimientos.
 * Solo una redirección a /login es error de sesión.
 */
export async function readBalancesFromHome(
  p: BalancesPage,
  log: Pick<Logger, "warn">,
  expiredMessage: string = WISE_SESSION_EXPIRED,
): Promise<{ raw: unknown; profileId: string | null } | null> {
  const [resp, navOk] = await Promise.all([
    p
      .waitForResponse(
        (r) => r.request().method() === "GET" && r.ok() && matchBalancesUrl(r.url()) !== null,
        { timeout: BALANCES_TIMEOUT_MS },
      )
      .catch(() => null),
    p
      .goto(`${WISE_WEB_ORIGIN}/home`, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS })
      .then(
        () => true,
        () => false,
      ),
  ]);
  if (!navOk) {
    if (p.url().includes("/login")) throw new BankSyncError("auth", expiredMessage);
    log.warn(
      "Wise: la página de inicio (/home) no cargó a tiempo; se siguen con los balances que alcanzaron a llegar o, si no, con las monedas de los movimientos.",
    );
  }
  if (!resp) return null;
  // El cuerpo se lee antes de cualquier otra navegación.
  try {
    return { raw: await resp.json(), profileId: matchBalancesUrl(resp.url()) };
  } catch {
    return null;
  }
}

export function createWiseWebProvider(
  deps: WiseWebDeps = {},
): Pick<BankProvider, "login" | "listAccounts" | "fetchMovements" | "notes" | "balances"> {
  const today = deps.today ?? (() => todayInTimeZone());
  let expiredMessage = WISE_SESSION_EXPIRED;

  let page: Page | null = null;
  let balancesRaw: unknown = null;
  let balancesProfileId: string | null = null;
  let launchpadBalances: WebBalance[] | null = null;
  let profileId: string | null = null;
  let balanceReports: ProviderBalance[] = []; // #116
  let items: WebItem[] | null = null;
  let currentKeepNames: string[] = [];
  const gatewayPaths = new Set<string>();
  const detailCache = new Map<string, DetailBundle>();
  const profileJsons: unknown[] = [];
  let notes: ProviderNote[] = [];
  let phase: Phase = "login";
  const diag = new Map<Phase, Set<string>>();
  let diagCount = 0;

  function onResponse(r: Response): void {
    const rt = r.request().resourceType();
    if (rt === "xhr" || rt === "fetch") {
      const tpl = diagPathTemplate(r.url());
      if (tpl && diagCount < DIAG_MAX) {
        const set = diag.get(phase) ?? new Set<string>();
        const line = `${r.request().method()} ${r.status()} ${tpl}`;
        if (!set.has(line)) {
          set.add(line);
          diagCount++;
        }
        diag.set(phase, set);
      }
    }
    const t = gatewayPathTemplate(r.url());
    if (t && gatewayPaths.size < 200) gatewayPaths.add(t);
    if (r.request().method() !== "GET") return;
    if (isProfileUrl(r.url())) {
      if (r.ok() && profileJsons.length < 5) {
        r.json()
          .then((j: unknown) => void profileJsons.push(j))
          .catch(() => {});
      }
      return;
    }
    const id = matchBalancesUrl(r.url());
    if (id === null || !r.ok()) return;
    r.json()
      .then((j: unknown) => {
        if (parseWebBalances(j) === null) return;
        balancesRaw = j;
        balancesProfileId = id;
      })
      .catch(() => {});
  }

  async function readBalances(ctx: ProviderContext, p: Page): Promise<void> {
    phase = "home";
    if (balancesRaw !== null) return;
    const r = await readBalancesFromHome(p, ctx.log, expiredMessage);
    if (r && balancesRaw === null && parseWebBalances(r.raw) !== null) {
      balancesRaw = r.raw;
      balancesProfileId = r.profileId;
    }
    if (balancesRaw === null && launchpadBalances === null) await readLaunchpad(ctx, p);
  }

  /** Respaldo 1: JSON server-rendered de /home (contenido de la página; no cookies, storage ni tokens). */
  async function readLaunchpad(ctx: ProviderContext, p: Page): Promise<void> {
    let nextData: unknown = null;
    try {
      if (!p.url().includes("/home")) return;
      nextData = parseNextData(
        await p.locator("script#__NEXT_DATA__").textContent({ timeout: 5_000 }),
      );
    } catch {
      nextData = null;
    }
    launchpadBalances = nextData === null ? null : parseLaunchpadBalances(nextData);
    if (launchpadBalances !== null) {
      ctx.log.info(`Wise: ${launchpadBalances.length} balances leídos del inicio (/home).`);
      return;
    }
    if (ctx.capture.enabled) {
      try {
        await ctx.capture.save("launchpad-shape", launchpadShape(nextData));
      } catch {
        // el diagnóstico nunca debe romper la corrida
      }
    }
  }

  async function fetchDetail(
    ctx: ProviderContext,
    p: Page,
    t: DetailTarget,
  ): Promise<DetailBundle | null> {
    for (let attempt = 0; attempt <= DETAIL_RETRIES; attempt++) {
      const bundle = emptyDetailBundle();
      const reads: Promise<void>[] = [];
      const handler = (r: Response): void => {
        if (r.request().method() !== "GET" || !r.ok()) return;
        const hit = classifyDetailUrl(r.url());
        if (!hit) return;
        if (hit.kind === "activityDetails" && !detailIdMatches(hit.id, t)) return;
        reads.push(
          r
            .json()
            .then((j: unknown) => addDetailResponse(bundle, hit, j, t.resourceId))
            .catch(() => {}),
        );
      };
      p.on("response", handler);
      try {
        await Promise.all([
          p
            .waitForResponse(
              (r) => {
                if (r.request().method() !== "GET" || !r.ok()) return false;
                const h = classifyDetailUrl(r.url());
                return h?.kind === "activityDetails" && detailIdMatches(h.id, t);
              },
              { timeout: DETAIL_TIMEOUT_MS },
            )
            .catch(() => null),
          p
            .goto(detailUrl(t), { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS })
            .catch(() => null),
        ]);
        await p.waitForLoadState("networkidle", { timeout: DETAIL_SETTLE_MS }).catch(() => {});
        await Promise.allSettled(reads);
      } finally {
        p.off("response", handler);
      }
      if (p.url().includes("/login")) throw new BankSyncError("auth", expiredMessage);
      if (hasDetailData(bundle)) return bundle;
      if (attempt < DETAIL_RETRIES) await ctx.humanPause(2000, 4000);
    }
    return null;
  }

  async function saveDiag(ctx: ProviderContext): Promise<void> {
    if (!ctx.capture.enabled) return;
    try {
      await ctx.capture.save("gateway-paths", {
        gateway: [...gatewayPaths].sort(),
        byPhase: Object.fromEntries([...diag].map(([k, v]) => [k, [...v].sort()])),
      });
    } catch {
      // el diagnóstico nunca debe romper la corrida
    }
  }

  async function fetchWindow(
    ctx: ProviderContext,
    p: Page,
    w: DateRange,
  ): Promise<{ activities: WiseActivity[]; pageSize: number }> {
    const [resp] = await Promise.all([
      p
        .waitForResponse(
          (r) => r.request().method() === "POST" && matchActivitiesUrl(r.url()) !== null,
          { timeout: ACTIVITIES_TIMEOUT_MS },
        )
        .catch(() => null),
      p.goto(allTransactionsUrl(w), { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS }),
    ]);
    if (!resp) {
      if (p.url().includes("/login")) throw new BankSyncError("auth", expiredMessage);
      throw new BankSyncError(
        "provider",
        `Wise no devolvió movimientos para ${w.from}..${w.to} (¿cambió la página?). Corre con --headful --capture .bank-sync/captures.`,
      );
    }
    const status = resp.status();
    if (status === 401 || status === 403) throw new BankSyncError("auth", expiredMessage);
    if (!resp.ok()) {
      throw new BankSyncError("provider", `Wise respondió ${status} al pedir movimientos.`);
    }
    const id = matchActivitiesUrl(resp.url());
    if (profileId === null) profileId = id;
    else if (id !== null && id !== profileId) {
      throw new BankSyncError("provider", "Cambió el perfil de Wise durante la corrida.");
    }
    const body: unknown = await resp.json();
    let pageSize = ACTIVITY_PAGE_SIZE;
    let req: ReqBody | null = null as ReqBody | null;
    try {
      req = resp.request().postDataJSON() as ReqBody | null;
      if (typeof req?.size === "number" && req.size > 0) pageSize = req.size;
    } catch {
      // sin cuerpo legible: se usa el tamaño por defecto
    }
    await ctx.capture.save(
      `activities-${w.from}`,
      scrubWebCapture(
        {
          request: { since: req?.since, until: req?.until, size: req?.size },
          response: body,
        },
        { keepNames: currentKeepNames },
      ),
    );
    return { activities: parseActivities(body), pageSize };
  }

  function safePostData(r: Response): unknown {
    try {
      return r.request().postDataJSON();
    } catch {
      return null;
    }
  }

  /** Lista de actividades de un jar (#24): la página del jar llama al mismo endpoint con su balanceId. */
  async function fetchJarList(
    ctx: ProviderContext,
    p: Page,
    jar: WalletAccount,
  ): Promise<WiseActivity[] | null> {
    const balanceId = jar.balanceId;
    if (balanceId === null) return null;
    const [resp] = await Promise.all([
      p
        .waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            matchActivitiesUrl(r.url()) !== null &&
            (requestBalanceIds(safePostData(r)) ?? []).includes(balanceId),
          { timeout: JAR_LIST_TIMEOUT_MS },
        )
        .catch(() => null),
      p
        .goto(jarActivitiesUrl(balanceId), { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS })
        .catch(() => null),
    ]);
    if (!resp) {
      if (p.url().includes("/login")) throw new BankSyncError("auth", expiredMessage);
      return null;
    }
    const status = resp.status();
    if (status === 401 || status === 403) throw new BankSyncError("auth", expiredMessage);
    if (!resp.ok()) return null;
    const id = matchActivitiesUrl(resp.url());
    if (id === null || id !== profileId) return null;
    const body: unknown = await resp.json();
    await ctx.capture.save(
      `jar-activities-${balanceId}`,
      scrubWebCapture(
        { request: { size: ACTIVITY_PAGE_SIZE, balanceIds: "[jar]" }, response: body },
        { keepNames: currentKeepNames },
      ),
    );
    return parseActivities(body);
  }

  return {
    async login(ctx: ProviderContext): Promise<void> {
      expiredMessage = wiseSessionExpiredMessage(ctx.launchedChrome === true);
      const { page: p } = await ctx.browser();
      page = p;
      p.on("response", onResponse);
      await p
        .goto(`${WISE_WEB_ORIGIN}/home`, {
          waitUntil: "domcontentloaded",
          timeout: NAV_TIMEOUT_MS,
        })
        .catch(() => null);
      await p
        .waitForURL((u) => isLoggedInUrl(u.toString()) || u.pathname.startsWith("/login"), {
          timeout: LOGIN_CHECK_MS,
        })
        .catch(() => {});
      if (isLoggedInUrl(p.url())) {
        ctx.log.info("Wise: sesión del navegador válida.");
        return;
      }
      if (!ctx.headful) {
        throw new BankSyncError(
          "auth",
          "Wise necesita una sesión iniciada. Corre con --connect (tu Chrome con la sesión de Wise abierta) o con --headful --save-session para iniciar sesión en la ventana del navegador.",
        );
      }
      if (ctx.launchedChrome === true) {
        ctx.log.info("Wise: no hay sesión iniciada en el perfil de Chrome del script.");
      }
      const wait = wiseLoginWait(ctx.launchedChrome === true);
      await ctx.waitForHuman({
        message: wait.message,
        done: async () => isLoggedInUrl(p.url()),
        timeoutMs: wait.timeoutMs,
        pollMs: 2_000,
        kind: "manual",
      });
      ctx.log.info("Wise: sesión iniciada.");
    },

    async listAccounts(ctx: ProviderContext): Promise<ExternalAccount[]> {
      const p = page;
      if (!p) throw new BankSyncError("provider", "El proveedor wise no inició sesión.");
      try {
      await readBalances(ctx, p);
      if (balancesRaw !== null) {
        await ctx.capture.save("balances", scrubWebCapture(balancesRaw));
      }
      // Los nombres de jars se conocen antes de leer las actividades (para no enmascararlos en capturas).
      const early = parseWebBalances(balancesRaw) ?? launchpadBalances;
      const jarNames = (early ?? []).flatMap((b) =>
        b.type === "SAVINGS" && b.name ? [b.name, `${b.currency} ${b.name}`] : [],
      );
      currentKeepNames = jarNames;

      phase = "activities";
      const acts = await collectActivities({
        range: ctx.range,
        today: today(),
        fetchWindow: (w) => fetchWindow(ctx, p, w),
        onWarn: (m) => ctx.log.warn(m),
        pause: () => ctx.humanPause(),
      });
      if (profileId === null) {
        throw new BankSyncError("provider", "Wise no indicó el perfil en las respuestas.");
      }

      let fromHome = true;
      let balances: WebBalance[] | null =
        balancesProfileId === profileId ? parseWebBalances(balancesRaw) : null;
      if ((balances === null || !balances.some((b) => b.type === "STANDARD")) && launchpadBalances) {
        balances = launchpadBalances;
      }
      if (balances === null || !balances.some((b) => b.type === "STANDARD")) {
        const found = new Set<string>();
        for (const a of acts) {
          if (!a.primaryAmount) continue;
          try {
            found.add(parseWiseAmount(a.primaryAmount).currency);
          } catch {
            // se ignora: el normalizador reportará el formato si hace falta
          }
        }
        const standards: WebBalance[] = [...found].map((currency) => ({
          id: null,
          currency,
          type: "STANDARD" as const,
          name: null,
        }));
        const jars = discoverJars(acts, { holderNames: extractHolderNames(profileJsons, profileId) });
        balances = [...standards, ...jars];
        fromHome = false;
        ctx.log.warn(
          "Wise: no se pudieron leer los balances (ni de la API ni del JSON de /home); se usan las monedas de los movimientos y los jars vistos en las actividades. Corre con --capture y comparte launchpad-shape.json y gateway-paths.json para ajustarlo.",
        );
        if (jars.length > 0) {
          ctx.log.info(
            `Wise: jars deducidos de las actividades: ${jars.map((j) => j.name).join(", ")} (se ofrecen en --link).`,
          );
        }
      }
      const accounts = webAccounts(profileId, balances);
      // Solo con los balances leídos del home; con el respaldo no hay saldos.
      balanceReports = fromHome
        ? accounts.flatMap((a) =>
            a.amountMinor === null
              ? []
              : [{ ref: a.ref, report: { kind: "balance" as const, balanceMinor: a.amountMinor } }],
          )
        : [];
      const keepNames = accounts.flatMap((a) =>
        a.jarName ? [a.jarName, `${a.currency} ${a.jarName}`] : [],
      );
      currentKeepNames = keepNames;

      // Listas de actividades por jar (#24): quién pagó cada movimiento.
      const jarTargets = fromHome
        ? accounts.filter((a) => a.balanceType === "SAVINGS" && a.balanceId !== null)
        : [];
      const lists: { jar: WalletAccount; activities: WiseActivity[] }[] = [];
      for (let i = 0; i < jarTargets.length; i++) {
        const jar = jarTargets[i];
        if (i > 0) await ctx.humanPause();
        let list: WiseActivity[] | null;
        try {
          list = await fetchJarList(ctx, p, jar);
        } catch (e) {
          if (e instanceof BankSyncError && e.code === "auth") throw e;
          list = null;
        }
        if (list === null) {
          ctx.log.warn(
            `Wise: no se pudo leer la lista de actividades del jar «${jar.name}»; sus envíos y cargas sin pista en el título quedan en el saldo principal.`,
          );
          continue;
        }
        if (list.length >= ACTIVITY_PAGE_SIZE) {
          let oldest: string | null = null;
          for (const a of list) {
            const iso = a.finishedOn ?? a.visibleOn;
            if (!iso) continue;
            try {
              const d = wiseDate(iso);
              if (oldest === null || d < oldest) oldest = d;
            } catch {
              // fecha inválida: se ignora
            }
          }
          if (oldest !== null && oldest > ctx.range.from) {
            ctx.log.warn(
              `Wise: la lista del jar «${jar.name}» trae solo sus ${list.length} actividades más recientes; las anteriores al ${oldest} podrían quedar en el saldo principal.`,
            );
          }
        }
        lists.push({ jar, activities: list });
      }
      const jarOf = jarMembership(lists);
      const all = lists.reduce((acc, l) => mergeActivities(acc, l.activities), acts);
      if (jarOf.size > 0) {
        ctx.log.debug(`Wise: ${jarOf.size} actividades atribuidas por lista de jar.`);
      }

      const { targets, truncated } = detailTargets(all, ctx.range);
      if (truncated > 0) {
        ctx.log.warn(
          `Wise: solo se abrió el detalle de ${targets.length} actividades; ${truncated} se clasificaron sin detalle.`,
        );
      }
      phase = "details";
      const missing: DetailTarget[] = [];
      for (let i = 0; i < targets.length; i++) {
        const t = targets[i];
        if (i > 0) await ctx.humanPause(1500, 3500);
        if (detailCache.has(t.resourceId)) continue;
        let bundle: DetailBundle | null;
        try {
          bundle = await fetchDetail(ctx, p, t);
        } catch (e) {
          if (e instanceof BankSyncError && e.code === "auth") throw e;
          bundle = null;
        }
        if (bundle === null) {
          missing.push(t);
          continue;
        }
        detailCache.set(t.resourceId, bundle);
        await ctx.capture.save(
          `detail-${String(i + 1).padStart(2, "0")}`,
          scrubWebCapture(bundle, { keepNames }),
        );
      }
      if (missing.length > 0) {
        ctx.log.warn(
          `Wise: no se pudo leer el detalle de ${missing.length} actividades (se reintentó una vez); se clasificaron con la lista o quedaron en revisión. Revisa el listado al final.`,
        );
      }
      if (targets.length > 0) {
        ctx.log.info(`Wise: detalle leído de ${detailCache.size} actividades.`);
      }

      const holderNames = extractHolderNames(profileJsons, profileId);
      const result = normalizeActivities(all, {
        range: ctx.range,
        accounts,
        details: detailCache,
        holderNames,
        jarOf,
      });
      for (const w of result.warnings) ctx.log.warn(w);
      ctx.log.debug(
        `Wise: ${result.stats.bridge} envíos puente, ${result.stats.balance} pagados con saldo.`,
      );
      notes = result.notes;
      items = result.items;
      ctx.log.info(`Wise: ${all.length} actividades leídas.`);
      return [...accounts, ...result.recipients].map(({ ref, name, kind, currency }) => ({
        ref,
        name,
        kind,
        currency,
      }));
      } finally {
        await saveDiag(ctx);
      }
    },

    notes(): readonly ProviderNote[] {
      return notes;
    },

    balances(): readonly ProviderBalance[] {
      return balanceReports;
    },

    async fetchMovements(
      _ctx: ProviderContext,
      account: ExternalAccount,
    ): Promise<ExternalMovement[]> {
      if (items === null) {
        throw new BankSyncError("provider", "Wise: no se listaron las cuentas antes de pedir movimientos.");
      }
      return items.filter((i) => i.ref === account.ref).map((i) => i.movement);
    },
  };
}
