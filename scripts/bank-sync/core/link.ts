// Flujo interactivo de --link: asocia cuentas del banco con cuentas de moneytor.
import type { ExternalAccount, Logger } from "./provider.ts";
import { suggestAccount } from "./text.ts";
import type { AccountForSuggestion } from "./text.ts";

export type LinkChoice = { externalRef: string; accountId: string };

const MAX_ATTEMPTS = 3;

export async function promptAccountLinks(opts: {
  unlinked: ExternalAccount[];
  accounts: AccountForSuggestion[];
  ask: (q: string) => Promise<string>;
  log: Logger;
}): Promise<LinkChoice[]> {
  const choices: LinkChoice[] = [];
  for (const external of opts.unlinked) {
    opts.log.info(
      `Cuenta del banco: «${external.name}» (${external.kind}, ${external.currency}, ref ${external.ref})`,
    );
    const candidates = opts.accounts
      .filter((a) => !a.archived && a.currency === external.currency)
      .sort((a, b) => a.name.localeCompare(b.name));
    if (candidates.length === 0) {
      opts.log.warn(
        `No tienes cuentas activas en ${external.currency}. Crea una en /cuentas y vuelve a correr con --link.`,
      );
      continue;
    }
    const suggested = suggestAccount(external, opts.accounts);
    const ordered = suggested
      ? [suggested, ...candidates.filter((a) => a.id !== suggested.id)]
      : candidates;
    ordered.forEach((a, i) => {
      opts.log.info(`  ${i + 1}) ${a.name}${suggested && a.id === suggested.id ? " (sugerida)" : ""}`);
    });
    opts.log.info("  0) Omitir");
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const answer = (await opts.ask("¿A qué cuenta de moneytor corresponde? [número]: ")).trim();
      if (answer === "" || answer === "0") break;
      const n = Number(answer);
      if (Number.isInteger(n) && n >= 1 && n <= ordered.length) {
        choices.push({ externalRef: external.ref, accountId: ordered[n - 1].id });
        break;
      }
      opts.log.warn(`Respuesta inválida: usa un número entre 0 y ${ordered.length}.`);
    }
  }
  return choices;
}
