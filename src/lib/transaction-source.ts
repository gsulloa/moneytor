// Origen de un movimiento: null = manual; "bank-sync:<proveedor>" = sincronizado. Puro y sin imports.
export const BANK_SYNC_SOURCE_PREFIX = "bank-sync:";
export const BANK_SYNC_PROVIDER_LABELS = {
  fake: "Prueba",
  falabella: "Falabella",
  bancochile: "Banco de Chile",
  wise: "Wise",
  "santander-es": "Santander España",
} as const;
export type BankSyncProviderId = keyof typeof BANK_SYNC_PROVIDER_LABELS;
export const BANK_SYNC_PROVIDER_IDS = Object.keys(
  BANK_SYNC_PROVIDER_LABELS,
) as BankSyncProviderId[];

export function isBankSyncProviderId(v: string): v is BankSyncProviderId {
  return Object.prototype.hasOwnProperty.call(BANK_SYNC_PROVIDER_LABELS, v);
}

export function bankSyncSource(provider: BankSyncProviderId): string {
  return `${BANK_SYNC_SOURCE_PREFIX}${provider}`;
}

/** Etiqueta corta para el badge; null si es manual (null) o vacío. `bank-sync:<x>` desconocido → "<x>". Otro valor → el mismo valor. */
export function sourceLabel(source: string | null): string | null {
  if (!source) return null;
  if (source.startsWith(BANK_SYNC_SOURCE_PREFIX)) {
    const id = source.slice(BANK_SYNC_SOURCE_PREFIX.length);
    if (!id) return null;
    return isBankSyncProviderId(id) ? BANK_SYNC_PROVIDER_LABELS[id] : id;
  }
  return source;
}
