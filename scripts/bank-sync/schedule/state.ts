// Estado de la agenda (.bank-sync/state.json): pausas, última corrida y huellas de revisión vistas.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { isSchedulableProvider, SCHEDULABLE_PROVIDERS } from "./constants.ts";
import type { SchedulableProviderId } from "./constants.ts";

export type PauseInfo = { since: string /* ISO */; code: "auth" | "blocked" };
export type ProviderRun = {
  at: string;
  finishedAt: string;
  trigger: "scheduled" | "run-now";
  exitCode: number | null;
  /** "ok" | BankSyncErrorCode | "unexpected" | "timeout" | "paused" | "missing_credentials" | "keychain_error" | "interrupted" */
  code: string;
  /** texto corto, sin glosas */
  summary: string;
};
export type ProviderState = {
  paused: PauseInfo | null;
  lastRun: ProviderRun | null;
  seenReviews: string[];
  /** Huellas de diferencias de saldo ya notificadas (#116). */
  seenBalanceDiffs?: string[];
};
export type ScheduleState = {
  version: 1;
  providers: Partial<Record<SchedulableProviderId, ProviderState>>;
  lastRun: {
    startedAt: string;
    finishedAt: string;
    trigger: "scheduled" | "run-now";
    skipped?: "locked";
  } | null;
};

const providerRunSchema = z.object({
  at: z.string(),
  finishedAt: z.string(),
  trigger: z.enum(["scheduled", "run-now"]),
  exitCode: z.number().nullable(),
  code: z.string(),
  summary: z.string(),
});
const providerStateSchema = z.object({
  paused: z.object({ since: z.string(), code: z.enum(["auth", "blocked"]) }).nullable(),
  lastRun: providerRunSchema.nullable(),
  seenReviews: z.array(z.string()),
  seenBalanceDiffs: z.array(z.string()).default([]),
});
/** Una clave opcional por proveedor programable: ninguno queda fuera del estado (#15). */
const providersSchema = z.object(
  Object.fromEntries(SCHEDULABLE_PROVIDERS.map((p) => [p, providerStateSchema.optional()])) as Record<
    SchedulableProviderId,
    z.ZodOptional<typeof providerStateSchema>
  >,
);
const stateSchema = z.object({
  version: z.literal(1),
  providers: providersSchema,
  lastRun: z
    .object({
      startedAt: z.string(),
      finishedAt: z.string(),
      trigger: z.enum(["scheduled", "run-now"]),
      skipped: z.literal("locked").optional(),
    })
    .nullable(),
});

export function emptyState(): ScheduleState {
  return { version: 1, providers: {}, lastRun: null };
}

export function providerState(s: ScheduleState, p: SchedulableProviderId): ProviderState {
  return s.providers[p] ?? { paused: null, lastRun: null, seenReviews: [], seenBalanceDiffs: [] };
}

export function readState(path: string): ScheduleState {
  try {
    const r = stateSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
    return r.success ? (r.data as ScheduleState) : emptyState();
  } catch {
    return emptyState();
  }
}

/** Escritura atómica (tmp + rename), carpeta 0700 y archivo 0600. */
export function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

export function writeState(path: string, s: ScheduleState): void {
  writeJsonAtomic(path, s);
}

export function setPause(
  s: ScheduleState,
  p: SchedulableProviderId,
  info: PauseInfo | null,
): ScheduleState {
  return {
    ...s,
    providers: { ...s.providers, [p]: { ...providerState(s, p), paused: info } },
  };
}

/** Despausa tras una corrida manual exitosa. true si había una pausa que limpiar. */
export function clearPauseAfterManualSuccess(repoRoot: string, p: string, now: Date): boolean {
  void now;
  if (!isSchedulableProvider(p)) return false;
  const path = join(repoRoot, ".bank-sync", "state.json");
  if (!existsSync(path)) return false;
  const state = readState(path);
  if (providerState(state, p).paused === null) return false;
  writeState(path, setPause(state, p, null));
  return true;
}
