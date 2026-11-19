// Eventos estructurados de la CLI (por stderr con --json-events) y huellas de ítems en revisión. Puro.
import { createHash } from "node:crypto";
import { z } from "zod";
import type { SyncCounts, SyncPlan } from "../../../src/lib/sync-engine/engine.ts";
import { isBankSyncProviderId } from "../../../src/lib/transaction-source.ts";
import type { BankSyncErrorCode } from "./errors.ts";
import type { ProviderId } from "./provider.ts";

export const EVENT_PREFIX = "BANK_SYNC_EVENT ";
export type HumanWaitKind = "second_factor" | "captcha" | "manual";
export type RunSummary = {
  committed: boolean; // se pidió --commit
  counts: SyncCounts;
  /** null sin commit o sin nada escrito */
  written: {
    importCreated: boolean;
    created: number;
    linked: number;
    transfers: number;
    converted: number;
  } | null;
  reviewFingerprints: string[]; // ordenadas y únicas
  unlinkedAccounts: number;
  /** Enlazadas que el proveedor no listó (nombre de la cuenta en moneytor): corrida parcial. */
  missingLinked: string[];
  /** Avisos no fatales del proveedor (no cambian el código de salida). */
  warnings: string[];
  /** #115: revisiones abiertas del usuario tras persistir (null/ausente: dry-run o falló). */
  openReviews?: number | null;
  /** Huellas de diferencias de saldo ≠ 0 tras el commit (#116). */
  balanceDiffs?: string[];
};
export type BankSyncEvent =
  | { v: 1; type: "waiting_human"; provider: ProviderId; kind: HumanWaitKind; timeoutSec: number }
  | { v: 1; type: "result"; provider: ProviderId; summary: RunSummary }
  | {
      v: 1;
      type: "error";
      provider: ProviderId | null;
      code: BankSyncErrorCode | "unexpected";
      exitCode: number;
    };

export const EMPTY_COUNTS: SyncCounts = {
  create: 0,
  link: 0,
  adopted: 0,
  transfer: 0,
  convert: 0,
  skipExisting: 0,
  skipPending: 0,
  skipInstallment: 0,
  review: 0,
};

const providerSchema = z.string().refine(isBankSyncProviderId);
const count = z.number().int().nonnegative();
const eventSchema = z.discriminatedUnion("type", [
  z.object({
    v: z.literal(1),
    type: z.literal("waiting_human"),
    provider: providerSchema,
    kind: z.enum(["second_factor", "captcha", "manual"]),
    timeoutSec: z.number().nonnegative(),
  }),
  z.object({
    v: z.literal(1),
    type: z.literal("result"),
    provider: providerSchema,
    summary: z.object({
      committed: z.boolean(),
      counts: z.object({
        create: count,
        link: count,
        adopted: count,
        transfer: count,
        convert: count,
        skipExisting: count,
        skipPending: count,
        skipInstallment: count,
        review: count,
      }),
      written: z
        .object({
          importCreated: z.boolean(),
          created: count,
          linked: count,
          transfers: count,
          converted: count,
        })
        .nullable(),
      reviewFingerprints: z.array(z.string()),
      unlinkedAccounts: count,
      missingLinked: z.array(z.string()).default([]),
      warnings: z.array(z.string()).default([]),
      openReviews: z.number().int().nonnegative().nullable().optional(),
      balanceDiffs: z.array(z.string()).default([]),
    }),
  }),
  z.object({
    v: z.literal(1),
    type: z.literal("error"),
    provider: providerSchema.nullable(),
    code: z.string(),
    exitCode: z.number().int(),
  }),
]);

export function formatEvent(e: BankSyncEvent): string {
  return EVENT_PREFIX + JSON.stringify(e);
}

export function parseEventLine(line: string): BankSyncEvent | null {
  if (!line.startsWith(EVENT_PREFIX)) return null;
  let json: unknown;
  try {
    json = JSON.parse(line.slice(EVENT_PREFIX.length));
  } catch {
    return null;
  }
  const r = eventSchema.safeParse(json);
  return r.success ? (r.data as BankSyncEvent) : null;
}

export function reviewFingerprint(provider: ProviderId, accountRef: string, externalId: string): string {
  return createHash("sha256").update(`${provider}|${accountRef}|${externalId}`).digest("hex").slice(0, 16);
}

export function summarizePlan(provider: ProviderId, plan: SyncPlan): string[] {
  const out = new Set<string>();
  for (const a of plan.actions) {
    if (a.kind !== "review") continue;
    const m = a.item.movement;
    const id =
      m.externalId !== "" ? m.externalId : `${m.date}|${String(m.amountMinor)}|${m.description}`;
    out.add(reviewFingerprint(provider, a.item.account.externalRef, id));
  }
  return [...out].sort();
}
