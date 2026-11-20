// Espera a que el select de fechas de facturación de la CMR termine de llenarse (#139).
// Lógica pura; el adaptador de Playwright está en `site.ts`.
import { readUntilStable } from "../../core/stable.ts";
import { parseDmy } from "./parse.ts";

export type CmrSelectRead = { index: number; options: string[]; selected: string; dateControl: boolean };
export type BillingSelect = { index: number; dates: string[]; specific: boolean };
export type BillingOptionsResult = { select: BillingSelect | null; stable: boolean; waitedMs: number };
export type BillingMessage = { level: "info" | "warn" | "debug"; text: string };

/** Select de fechas: el de `formcontrolname="dateOnChange"` si tiene fechas; si no, el genérico con más fechas
 *  (empate: menor índice). `dates` = solo opciones con fecha dd/mm/aaaa, en el orden del sitio. null si ninguno. */
export function pickBillingSelect(selects: readonly CmrSelectRead[]): BillingSelect | null {
  let best: BillingSelect | null = null;
  for (const s of selects) {
    const dates = s.options.filter((o) => parseDmy(o) !== null);
    if (dates.length === 0) continue;
    const cand: BillingSelect = { index: s.index, dates, specific: s.dateControl };
    if (best === null) best = cand;
    else if (cand.specific && !best.specific) best = cand;
    else if (cand.specific === best.specific && cand.dates.length > best.dates.length) best = cand;
  }
  return best;
}

export async function waitForBillingOptions(o: {
  read: () => Promise<BillingSelect | null>;
  minOptions: number; // 2: una sola fecha no cuenta como estable
  stableMs: number;
  timeoutMs: number;
  everyMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}): Promise<BillingOptionsResult> {
  const start = o.now();
  let lastSeen: BillingSelect | null = null;
  const r = await readUntilStable<BillingSelect>({
    read: async () => {
      const v = await o.read();
      if (v !== null) lastSeen = v;
      return v && v.dates.length >= o.minOptions ? v : null;
    },
    key: (v) => `${v.index}|${v.dates.join(",")}`,
    stableMs: o.stableMs,
    timeoutMs: o.timeoutMs,
    everyMs: o.everyMs,
    sleep: o.sleep,
    now: o.now,
  });
  return { select: r.value ?? lastSeen, stable: r.stable, waitedMs: o.now() - start };
}

export function billingOptionsMessages(r: BillingOptionsResult): BillingMessage[] {
  if (r.select === null)
    return [{ level: "warn", text: "Banco Falabella no mostró fechas de facturación de la CMR." }];
  const { dates, specific } = r.select;
  const n = dates.length;
  const s = Math.round(r.waitedMs / 1000);
  const sorted = [...dates].sort((a, b) => {
    const x = parseDmy(a) ?? "";
    const y = parseDmy(b) ?? "";
    return x < y ? -1 : x > y ? 1 : 0;
  });
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  const out: BillingMessage[] = [
    {
      level: "info",
      text: `Banco Falabella: la CMR muestra ${n} fecha(s) de facturación (de ${min} a ${max})${specific ? "" : " (select genérico; no se encontró el de fechas)"}.`,
    },
  ];
  if (n === 1)
    out.push({
      level: "warn",
      text: `Banco Falabella: la CMR mostró solo 1 fecha de facturación (${dates[0]}) tras esperar ${s} s; si la tarjeta tiene más estados de cuenta, podrían faltar. Corre con --headful --capture.`,
    });
  else if (!r.stable)
    out.push({
      level: "warn",
      text: `Banco Falabella: la lista de fechas de facturación de la CMR no terminó de estabilizarse (${n} fechas tras ${s} s); se usa la última lectura.`,
    });
  return out;
}
