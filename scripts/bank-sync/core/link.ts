// Flujo interactivo de --link/--relink: asocia cuentas del banco con cuentas de moneytor
// (elegir una existente o crear una nueva). Las decisiones se escriben en run.ts.
import { ACCOUNT_TYPES, ACCOUNT_TYPE_LABELS } from "../../../src/lib/accounts.ts";
import type { AccountInput } from "../../../src/lib/accounts.ts";
import { formatMoney } from "../../../src/lib/money.ts";
import {
  buildLinkOptions,
  defaultNewAccount,
  describeOption,
  isExplicitYes,
  linkWarningMessages,
  parseNewAccountInput,
} from "./link-logic.ts";
import type { AnyAccountLink } from "./link-logic.ts";
import type { ExternalAccount, Logger } from "./provider.ts";
import { compatibleAccountType } from "./text.ts";
import type { AccountForSuggestion } from "./text.ts";

export type LinkDecision =
  | { kind: "link"; externalRef: string; accountId: string }
  | { kind: "create"; externalRef: string; input: AccountInput };

export type CurrentLink = { accountId: string; accountName: string; note: string | null };

const MAX_ATTEMPTS = 3;

type Ask = (q: string) => Promise<string>;
type Fresh = NonNullable<ReturnType<typeof defaultNewAccount>>;

async function askNewAccount(
  external: ExternalAccount,
  fresh: Fresh,
  ask: Ask,
  log: Logger,
): Promise<AccountInput | null> {
  const values = {
    name: fresh.name,
    type: fresh.type as string,
    currency: fresh.currency as string,
    initialBalance: "",
  };
  const fields: { key: "name" | "type" | "initialBalance"; prompt: string }[] = [
    { key: "name", prompt: `Nombre [${fresh.name}]: ` },
    { key: "type", prompt: `Tipo (${ACCOUNT_TYPES.join(", ")}) [${fresh.type}]: ` },
  ];
  for (const field of fields) {
    let done = false;
    for (let attempt = 0; attempt < MAX_ATTEMPTS && !done; attempt++) {
      const answer = (await ask(field.prompt)).trim();
      const candidate = { ...values, [field.key]: answer === "" ? values[field.key] : answer };
      const parsed = parseNewAccountInput(candidate);
      const error = parsed.ok ? undefined : parsed.errors[field.key];
      if (error) {
        log.warn(error);
        continue;
      }
      values[field.key] = candidate[field.key];
      done = true;
    }
    if (!done) {
      log.warn("Demasiados intentos inválidos: no se creó la cuenta.");
      return null;
    }
  }
  log.info(`Moneda: ${fresh.currency} (la de la cuenta del banco)`);
  let result: AccountInput | null = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS && !result; attempt++) {
    const answer = (await ask("Saldo inicial [0]: ")).trim();
    const parsed = parseNewAccountInput({ ...values, initialBalance: answer });
    if (parsed.ok) result = parsed.input;
    else log.warn(parsed.errors.initialBalance ?? Object.values(parsed.errors)[0] ?? "Valor inválido.");
  }
  if (!result) {
    log.warn("Demasiados intentos inválidos: no se creó la cuenta.");
    return null;
  }
  if (result.type !== compatibleAccountType(external.kind)) {
    log.warn(
      `El tipo «${ACCOUNT_TYPE_LABELS[result.type]}» no corresponde a esta cuenta del banco («${ACCOUNT_TYPE_LABELS[compatibleAccountType(external.kind)]}»). Las transferencias entre estas cuentas no se van a detectar.`,
    );
  }
  log.info(
    `Se creará la cuenta «${result.name}» (${ACCOUNT_TYPE_LABELS[result.type]}, ${result.currency}, saldo inicial ${formatMoney(result.initialBalanceMinor, result.currency)}) y se enlazará a «${external.name}». Esto escribe en la base aunque no uses --commit.`,
  );
  if (!isExplicitYes(await ask('¿Crear la cuenta? Escribe "s" para confirmar [s/N]: '))) {
    log.info("No se creó la cuenta.");
    return null;
  }
  return result;
}

export async function promptAccountLinks(opts: {
  providerId: string;
  /** Las que se preguntan (todas con --relink). */
  externals: ExternalAccount[];
  /** ref → enlace actual (note: "archivada" | "otra moneda" | null). */
  current: ReadonlyMap<string, CurrentLink>;
  accounts: AccountForSuggestion[];
  /** Todos los enlaces del usuario (todos los proveedores). */
  links: AnyAccountLink[];
  ask: Ask;
  log: Logger;
}): Promise<LinkDecision[]> {
  const { log, ask } = opts;
  const decisions: LinkDecision[] = [];
  const sessionLinks: AnyAccountLink[] = [];

  for (const external of opts.externals) {
    log.info(
      `Cuenta del banco: «${external.name}» (${external.kind}, ${external.currency}, ref ${external.ref})`,
    );
    const current = opts.current.get(external.ref);
    if (current) {
      log.info(`  Enlace actual: «${current.accountName}»${current.note ? ` (${current.note})` : ""}`);
    }
    const options = buildLinkOptions({
      external,
      providerId: opts.providerId,
      accounts: opts.accounts,
      links: [...opts.links, ...sessionLinks],
    });
    const fresh = defaultNewAccount(external);
    if (options.length === 0 && !fresh) {
      log.warn(
        `No tienes cuentas activas en ${external.currency} y moneytor no soporta esa moneda para crear una.`,
      );
      continue;
    }
    options.forEach((o, i) => log.info(`  ${i + 1}) ${describeOption(o)}`));
    if (fresh) {
      log.info(
        `  c) Crear cuenta nueva en moneytor («${fresh.name}», ${ACCOUNT_TYPE_LABELS[fresh.type]}, ${fresh.currency})`,
      );
    }
    log.info(current ? "  0) Mantener el enlace actual" : "  0) Omitir");

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const answer = (await ask("¿A qué cuenta de moneytor corresponde? [número, c o 0]: "))
        .trim()
        .toLowerCase();
      if (answer === "" || answer === "0") break;

      if (answer === "c" && fresh) {
        const input = await askNewAccount(external, fresh, ask, log);
        if (input) {
          decisions.push({ kind: "create", externalRef: external.ref, input });
          break;
        }
        continue;
      }

      const n = Number(answer);
      if (Number.isInteger(n) && n >= 1 && n <= options.length) {
        const option = options[n - 1];
        if (current && option.account.id === current.accountId) {
          log.info("Se mantiene el enlace actual.");
          break;
        }
        if (option.warnings.length > 0) {
          for (const line of linkWarningMessages(option, external)) log.warn(line);
          if (!isExplicitYes(await ask('¿Enlazar igual? Escribe "s" para confirmar [s/N]: '))) {
            log.info("No se enlazó.");
            continue;
          }
        }
        decisions.push({ kind: "link", externalRef: external.ref, accountId: option.account.id });
        sessionLinks.push({
          provider: opts.providerId,
          externalRef: external.ref,
          accountId: option.account.id,
        });
        break;
      }
      log.warn(
        `Respuesta inválida: usa un número entre 0 y ${options.length}${fresh ? " o c" : ""}.`,
      );
    }
  }
  return decisions;
}
