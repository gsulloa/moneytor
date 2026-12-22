// Configuración de la agenda (.bank-sync/schedule.json). Sin credenciales.
import { readFileSync } from "node:fs";
import { z } from "zod";
import { BankSyncError } from "../core/errors.ts";
import { DEFAULT_MODES, DEFAULT_ONCE_DAILY, LEGACY_DEFAULT_MODES, SCHEDULABLE_PROVIDERS } from "./constants.ts";
import type { BrowserMode, SchedulableProviderId } from "./constants.ts";
import { writeJsonAtomic } from "./state.ts";
import { parseTimes } from "./times.ts";

export type ScheduleConfig = {
  version: 1;
  email: string;
  providers: SchedulableProviderId[];
  times: string[]; // "HH:MM"
  /** Overrides del modo por banco; lo que falta usa DEFAULT_MODES. */
  modes?: Partial<Record<SchedulableProviderId, BrowserMode>>;
  /** 2 = `modes` guarda solo overrides. Ausente = formato #63 (mapa completo con defaults). */
  modesVersion?: 2;
  /**
   * Proveedores que corren como máximo una vez al día (se saltan si ya terminaron ok hoy en
   * America/Santiago). Ausente = DEFAULT_ONCE_DAILY.
   */
  onceDaily?: SchedulableProviderId[];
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
  modesVersion: z.literal(2).optional(),
  onceDaily: z
    .array(z.enum(SCHEDULABLE_PROVIDERS))
    .refine((l) => new Set(l).size === l.length)
    .optional(),
  keepDays: z.number().int().min(1).max(90),
  nodePath: z.string().min(1),
  tsxCli: z.string().min(1),
  installedAt: z.string(),
});

export function onceDailyFor(
  config: Pick<ScheduleConfig, "onceDaily">,
): readonly SchedulableProviderId[] {
  return config.onceDaily ?? DEFAULT_ONCE_DAILY;
}

export function modeFor(
  config: Pick<ScheduleConfig, "modes" | "modesVersion">,
  p: SchedulableProviderId,
): BrowserMode {
  const stored = config.modes?.[p];
  if (stored === undefined) return DEFAULT_MODES[p];
  // Formato #63: el mapa traía los defaults de entonces; solo lo distinto fue elegido a mano.
  if (config.modesVersion !== 2 && stored === LEGACY_DEFAULT_MODES[p]) return DEFAULT_MODES[p];
  return stored;
}

/** Modo efectivo de cada banco agendable. */
export function effectiveModes(
  config: Pick<ScheduleConfig, "modes" | "modesVersion"> | null,
): Record<SchedulableProviderId, BrowserMode> {
  return Object.fromEntries(
    SCHEDULABLE_PROVIDERS.map((p) => [p, config ? modeFor(config, p) : DEFAULT_MODES[p]]),
  ) as Record<SchedulableProviderId, BrowserMode>;
}

/** Lo que se guarda en schedule.json: solo los bancos cuyo modo difiere del default. */
export function modeOverrides(
  modes: Record<SchedulableProviderId, BrowserMode>,
): Partial<Record<SchedulableProviderId, BrowserMode>> {
  const out: Partial<Record<SchedulableProviderId, BrowserMode>> = {};
  for (const p of SCHEDULABLE_PROVIDERS) if (modes[p] !== DEFAULT_MODES[p]) out[p] = modes[p];
  return out;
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
