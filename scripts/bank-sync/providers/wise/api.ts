// Proveedor Wise, modo API (API oficial con token personal; SCA firmada con clave RSA del usuario).
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { BankSyncError } from "../../core/errors.ts";
import { promptHidden } from "../../core/prompt.ts";
import type {
  BankProvider,
  Credentials,
  DateRange,
  ExternalAccount,
  ExternalMovement,
  ProviderContext,
  ProviderParamSpec,
} from "../../core/provider.ts";
import { WISE_API_BASE_URL, createWiseClient, resolveBaseUrl } from "./client.ts";
import type { FetchLike, WiseClient } from "./client.ts";
import {
  normalizeStatement,
  parseBalances,
  parseProfileType,
  parseProfiles,
  parseStatement,
  pickProfile,
  scrubForCapture,
  statementWindows,
  wiseAccounts,
} from "./parse.ts";
import type { WiseBalance, WiseProfile } from "./parse.ts";
import { loadSigningKey, signOneTimeToken } from "./sca.ts";

export type WiseApiDeps = {
  fetchImpl?: FetchLike;
  env?: Readonly<Record<string, string | undefined>>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  isTty?: boolean;
  promptToken?: (question: string) => Promise<string>;
};

export const WISE_API_PARAMS: readonly ProviderParamSpec[] = [
  {
    name: "token",
    flag: "--token",
    env: "WISE_API_TOKEN",
    secret: true,
    required: false,
    description: "Solo --mode api: token personal de Wise con permiso de solo lectura (si falta, se pide oculto)",
  },
  {
    name: "privateKey",
    flag: "--private-key",
    env: "WISE_PRIVATE_KEY_PATH",
    secret: false,
    required: false,
    description: "Solo --mode api: ruta a la clave privada RSA (PEM) para la SCA de los extractos (perfiles UE/UK)",
  },
  {
    name: "profile",
    flag: "--profile",
    env: "WISE_PROFILE",
    secret: false,
    required: false,
    description: "Solo --mode api: perfil de Wise: personal (por defecto) o business",
  },
];

export function createWiseApiProvider(deps: WiseApiDeps = {}): BankProvider {
  const fetchImpl: FetchLike = deps.fetchImpl ?? ((url, init) => fetch(url, init));
  const env = deps.env ?? process.env;
  const now = deps.now ?? (() => new Date());
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolveSleep) => setTimeout(resolveSleep, ms)));

  const isTty = deps.isTty ?? Boolean(process.stdin.isTTY);
  const promptToken = deps.promptToken ?? promptHidden;

  let client: WiseClient | null = null;
  let profile: WiseProfile | null = null;
  let balanceByRef: Map<string, WiseBalance> | null = null;

  function ready(): { client: WiseClient; profile: WiseProfile } {
    if (!client || !profile) {
      throw new BankSyncError("provider", "El proveedor wise no inició sesión.");
    }
    return { client, profile };
  }

  return {
    id: "wise",
    label: "Wise",
    usesBrowser: false,
    params: WISE_API_PARAMS,

    async login(ctx: ProviderContext, creds: Credentials): Promise<void> {
      const profileType = parseProfileType(creds.profile);
      const baseUrl = resolveBaseUrl(env.WISE_API_BASE_URL);
      if (baseUrl !== WISE_API_BASE_URL) {
        ctx.log.warn(`Usando WISE_API_BASE_URL=${baseUrl} (solo pruebas locales).`);
      }
      let sign: ((ott: string) => string) | null = null;
      if (creds.privateKey) {
        const raw = creds.privateKey;
        const expanded = raw === "~" || raw.startsWith("~/") ? resolve(homedir(), raw.slice(2)) : raw;
        const p = resolve(expanded);
        if (!existsSync(p)) {
          throw new BankSyncError("config", `No existe la clave privada ${p} (--private-key).`);
        }
        const key = loadSigningKey(readFileSync(p, "utf8"));
        sign = (ott) => signOneTimeToken(ott, key);
      }
      let token = creds.token?.trim() || "";
      if (!token) {
        const missing = new BankSyncError(
          "config",
          "Falta --token (o la variable WISE_API_TOKEN) para --mode api.",
        );
        if (!isTty) throw missing;
        token = (await promptToken("Token de API de Wise (solo lectura): ")).trim();
        if (!token) throw missing;
        ctx.redact(token);
      }
      const c = createWiseClient({
        token,
        baseUrl,
        fetchImpl,
        sign,
        sleep,
        log: ctx.log,
        onSensitive: (...v) => ctx.redact(...v),
      });
      const raw = await c.listProfiles();
      const profiles = parseProfiles(raw);
      ctx.redact(...profiles.flatMap((p) => p.holderNames));
      await ctx.capture.save("profiles", scrubForCapture(raw));
      profile = pickProfile(profiles, profileType);
      client = c;
      ctx.log.info(`Wise: perfil ${profileType} listo.`);
    },

    async listAccounts(ctx: ProviderContext): Promise<ExternalAccount[]> {
      const r = ready();
      const raw = await r.client.listBalances(r.profile.id);
      await ctx.capture.save("balances", scrubForCapture(raw));
      const { accounts, balanceByRef: map } = wiseAccounts(r.profile, parseBalances(raw));
      balanceByRef = map;
      return accounts;
    },

    async fetchMovements(
      ctx: ProviderContext,
      account: ExternalAccount,
      range: DateRange,
    ): Promise<ExternalMovement[]> {
      const r = ready();
      const balance = balanceByRef?.get(account.ref);
      if (!balance) {
        throw new BankSyncError("provider", `Wise no devolvió el balance ${account.ref}.`);
      }
      const out: ExternalMovement[] = [];
      for (const w of statementWindows(range, now())) {
        const raw = await r.client.getStatement({
          profileId: r.profile.id,
          balanceId: balance.id,
          currency: balance.currency,
          ...w,
        });
        const st = parseStatement(raw);
        ctx.redact(...st.holderNames);
        await ctx.capture.save(
          `statement-${balance.currency.toLowerCase()}`,
          scrubForCapture(raw),
        );
        out.push(...normalizeStatement(st.transactions, account.currency, range));
      }
      return out;
    },
  };
}
