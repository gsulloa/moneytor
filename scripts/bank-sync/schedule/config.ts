// Configuración de la agenda (.bank-sync/schedule.json). Sin credenciales.
import { readFileSync } from "node:fs";
import { z } from "zod";
import { BankSyncError } from "../core/errors.ts";
import { DEFAULT_MODES, SCHEDULABLE_PROVIDERS } from "./constants.ts";
import type { BrowserMode, SchedulableProviderId } from "./constants.ts";
import { writeJsonAtomic } from "./state.ts";
import { parseTimes } from "./times.ts";

export type ScheduleConfig = {
  version: 1;
  email: string;
  providers: SchedulableProviderId[];
  times: string[]; // "HH:MM"
  /** Modo del navegador por banco; si falta (configs antiguas) se usa DEFAULT_MODES. */
  modes?: Partial<Record<SchedulableProviderId, BrowserMode>>;
  keepDays: number;
  nodePath: string;
  tsxCli: string;
  installedAt: string;
};

export const scheduleConfigSchema = z.object({
  version: z.literal(1),
  email: z.email(),
  providers: z
    .array(z.enum(SCHEDULABLE_PROVIDERS))
    .min(1)
    .refine((l) => new Set(l).size === l.length),
  times: z.array(z.string()).min(1).refine((l) => parseTimes(l.join(",")).ok),
  modes: z
    .object({
      bancochile: z.enum(["headless", "headful"]).optional(),
      falabella: z.enum(["headless", "headful"]).optional(),
    })
    .strict()
    .optional(),
  keepDays: z.number().int().min(1).max(90),
  nodePath: z.string().min(1),
  tsxCli: z.string().min(1),
  installedAt: z.string(),
});

export function modeFor(
  config: Pick<ScheduleConfig, "modes">,
  p: SchedulableProviderId,
): BrowserMode {
  return config.modes?.[p] ?? DEFAULT_MODES[p];
}

export function readConfig(path: string): ScheduleConfig | null {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    json = null;
  }
  const r = scheduleConfigSchema.safeParse(json);
  if (!r.success) {
    throw new BankSyncError(
      "config",
      "schedule.json inválido: reinstala con pnpm bank-sync:schedule install",
    );
  }
  return r.data;
}

export function writeConfig(path: string, c: ScheduleConfig): void {
  writeJsonAtomic(path, c);
}
