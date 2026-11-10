// Configuración de la agenda (.bank-sync/schedule.json). Sin credenciales.
import { readFileSync } from "node:fs";
import { z } from "zod";
import { BankSyncError } from "../core/errors.ts";
import { SCHEDULABLE_PROVIDERS } from "./constants.ts";
import type { SchedulableProviderId } from "./constants.ts";
import { writeJsonAtomic } from "./state.ts";
import { parseTimes } from "./times.ts";

export type ScheduleConfig = {
  version: 1;
  email: string;
  providers: SchedulableProviderId[];
  times: string[]; // "HH:MM"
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
  keepDays: z.number().int().min(1).max(90),
  nodePath: z.string().min(1),
  tsxCli: z.string().min(1),
  installedAt: z.string(),
});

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
