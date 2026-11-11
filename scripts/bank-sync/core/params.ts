// Resolución de parámetros del proveedor: flag → variable de entorno → prompt.
import { BankSyncError } from "./errors.ts";
import type { Credentials, Logger, ProviderParamSpec } from "./provider.ts";
import type { SecretScrubber } from "./secrets.ts";

export async function resolveParams(
  specs: readonly ProviderParamSpec[],
  values: Record<string, string | undefined>,
  deps: {
    env: NodeJS.ProcessEnv;
    scrubber: SecretScrubber;
    log: Logger;
    promptHidden: (q: string) => Promise<string>;
    promptText: (q: string) => Promise<string>;
    isTty?: boolean;
  },
): Promise<Credentials> {
  const out: Record<string, string | undefined> = {};
  const tty = deps.isTty ?? Boolean(process.stdin.isTTY);
  for (const spec of specs) {
    let value: string | undefined = values[spec.name] || undefined;
    const fromFlag = value !== undefined;
    if (value === undefined && spec.env) value = deps.env[spec.env] || undefined;
    if (value === undefined && spec.required && spec.prompt && tty) {
      const answer = spec.secret
        ? await deps.promptHidden(`${spec.prompt}: `)
        : await deps.promptText(`${spec.prompt}: `);
      value = answer.trim() || undefined;
    }
    if (value === undefined && spec.required) {
      throw new BankSyncError(
        "config",
        `Falta ${spec.flag}${spec.env ? ` (o la variable ${spec.env})` : ""}.`,
      );
    }
    if (value !== undefined && spec.secret) {
      deps.scrubber.addSecret(value);
      if (fromFlag) {
        deps.log.warn(
          `Pasaste ${spec.flag} como argumento: queda en el historial del shell. Usa ${spec.env ?? "una variable de entorno"} o deja que el script lo pida.`,
        );
      }
    }
    out[spec.name] = value;
  }
  return out;
}
