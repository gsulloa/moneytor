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

// Movimientos escritos por el importador web de formatos de banco: "import:<formato>".
export const IMPORT_SOURCE_PREFIX = "import:";
export const BANK_FORMAT_LABELS = { "santander-es": "Santander España" } as const;
export type BankFormatId = keyof typeof BANK_FORMAT_LABELS;
export const BANK_FORMAT_IDS = Object.keys(BANK_FORMAT_LABELS) as [
  BankFormatId,
  ...BankFormatId[],
];

export function importSource(id: BankFormatId): string {
  return `${IMPORT_SOURCE_PREFIX}${id}`;
}

/** Etiqueta corta para el badge; null si es manual (null) o vacío. `bank-sync:<x>` desconocido → "<x>". Otro valor → el mismo valor. */
export function sourceLabel(source: string | null): string | null {
  if (!source) return null;
  if (source.startsWith(BANK_SYNC_SOURCE_PREFIX)) {
    const id = source.slice(BANK_SYNC_SOURCE_PREFIX.length);
    if (!id) return null;
    return isBankSyncProviderId(id) ? BANK_SYNC_PROVIDER_LABELS[id] : id;
  }
  if (source.startsWith(IMPORT_SOURCE_PREFIX)) {
    const id = source.slice(IMPORT_SOURCE_PREFIX.length);
    if (!id) return null;
    const label = Object.prototype.hasOwnProperty.call(BANK_FORMAT_LABELS, id)
      ? BANK_FORMAT_LABELS[id as BankFormatId]
      : id;
    return `${label} (archivo)`;
  }
  return source;
}

/** Proveedor de bank-sync al que corresponde cada formato de archivo (misma cuenta, misma clave de enlace). */
export const BANK_FORMAT_PROVIDERS: Record<BankFormatId, BankSyncProviderId> = {
  "santander-es": "santander-es",
};

/** Orígenes `import:<formato>` del mismo banco que `provider` (p. ej. santander-es → ["import:santander-es"]). */
export function importSourcesForProvider(provider: string): string[] {
  return BANK_FORMAT_IDS.filter((id) => BANK_FORMAT_PROVIDERS[id] === provider).map(importSource);
}
