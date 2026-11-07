// Registro de proveedores. Las entradas están separadas por una línea de comentario a propósito:
// así cada PR paralelo (BS-2/3/4) cambia una línea distinta y no hay conflictos de git.
import type { ProviderFactory, ProviderId } from "./provider.ts";

export type ProviderLoader = () => Promise<ProviderFactory>;

export const PROVIDERS: Record<ProviderId, ProviderLoader | null> = {
  fake: async () => (await import("../providers/fake/index.ts")).createFakeProvider,
  // BS-2 (#30): reemplazar null por async () => (await import("../providers/falabella/index.ts")).createFalabellaProvider
  falabella: null,
  // BS-3 (#31): Banco de Chile (Playwright para login + API REST del portal)
  bancochile: async () => (await import("../providers/bancochile/index.ts")).createBancoChileProvider,
  // BS-4 (#32): reemplazar null por el loader de ../providers/wise/index.ts
  wise: async () => (await import("../providers/wise/index.ts")).createWiseProvider,
};

export const PENDING_UNIT: Record<ProviderId, string | null> = {
  fake: null,
  falabella: "BS-2 (#30)",
  bancochile: null,
  wise: null,
};
