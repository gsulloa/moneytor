// Proveedor Wise: despachador entre el modo navegador (por defecto) y el modo API (token personal).
import { BankSyncError } from "../../core/errors.ts";
import type {
  BankProvider,
  Credentials,
  DateRange,
  ExternalAccount,
  ExternalMovement,
  ProviderBalance,
  ProviderContext,
  ProviderNote,
  ProviderParamSpec,
} from "../../core/provider.ts";
import { WISE_API_PARAMS, createWiseApiProvider } from "./api.ts";
import type { WiseApiDeps } from "./api.ts";
import { verifyWiseConnectedSession } from "./connect.ts";
import { createWiseWebProvider } from "./web.ts";
import type { WiseWebDeps } from "./web.ts";
import { parseWiseMode } from "./web-parse.ts";

export type WiseProviderDeps = WiseApiDeps & WiseWebDeps;

const MODE_PARAM: ProviderParamSpec = {
  name: "mode",
  flag: "--mode",
  env: "WISE_MODE",
  secret: false,
  required: false,
  description:
    "browser (por defecto: sesión del navegador; con --connect a tu Chrome, con --launch-chrome en el Chrome que abre el script, o login manual con --headful) o api (token personal; no sirve para extractos de perfiles UE/UK)",
};

type Impl = Pick<BankProvider, "login" | "listAccounts" | "fetchMovements" | "notes" | "balances">;

export function createWiseProvider(deps: WiseProviderDeps = {}): BankProvider {
  let impl: Impl | null = null;

  function ready(): Impl {
    if (!impl) throw new BankSyncError("provider", "El proveedor wise no inició sesión.");
    return impl;
  }

  return {
    id: "wise",
    label: "Wise",
    // Todo se baja en listAccounts (activities/list trae todos los balances): no hay navegación por cuenta.
    usesBrowser: false,
    params: [MODE_PARAM, ...WISE_API_PARAMS],

    async login(ctx: ProviderContext, creds: Credentials): Promise<void> {
      const mode = parseWiseMode(creds.mode);
      ctx.log.info(`Wise: modo ${mode}.`);
      if (mode === "browser") {
        if (creds.token || creds.privateKey || creds.profile) {
          ctx.log.info(
            "Modo navegador: se ignoran --token, --private-key y --profile (solo aplican a --mode api).",
          );
        }
        if (ctx.connected) await verifyWiseConnectedSession(ctx);
        impl = createWiseWebProvider(deps);
      } else {
        if (ctx.connected) ctx.log.info("Modo API: se ignora --connect (no usa navegador).");
        if (ctx.launchedChrome) ctx.log.info("Modo API: se ignora --launch-chrome (no usa navegador).");
        impl = createWiseApiProvider(deps);
      }
      return impl.login(ctx, creds);
    },

    listAccounts(ctx: ProviderContext): Promise<ExternalAccount[]> {
      return ready().listAccounts(ctx);
    },

    notes(): readonly ProviderNote[] {
      return impl?.notes?.() ?? [];
    },

    balances(): readonly ProviderBalance[] {
      return impl?.balances?.() ?? [];
    },

    fetchMovements(
      ctx: ProviderContext,
      account: ExternalAccount,
      range: DateRange,
    ): Promise<ExternalMovement[]> {
      return ready().fetchMovements(ctx, account, range);
    },
  };
}
