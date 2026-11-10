// Cuentas enlazadas que el proveedor no listó en esta corrida (p. ej. una tarjeta que no cargó a tiempo). Puro.
import type { ExternalAccount } from "./provider.ts";

export type LinkRef = { externalRef: string; accountName: string; archived: boolean };
export type MissingLinked = { ref: string; accountName: string };

export function findMissingLinked(
  externals: readonly ExternalAccount[],
  links: readonly LinkRef[],
): MissingLinked[] {
  const found = new Set(externals.map((e) => e.ref));
  return links
    .filter((l) => !l.archived && !found.has(l.externalRef))
    .map((l) => ({ ref: l.externalRef, accountName: l.accountName }));
}

export function missingLinkedWarning(m: MissingLinked): string {
  return `No se encontró «${m.accountName}» (${m.ref}), que está enlazada: sus movimientos no se sincronizaron en esta corrida.`;
}
