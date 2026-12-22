// Banda de tipo de cambio plausible para emparejar transferencias entre monedas. Puro.
import { z } from "zod";
import { displayExponent } from "../money.ts";

export type FxBandConfig = { min: number; max: number };
export type FxBand = {
  pair: string;
  numerator: string;
  denominator: string;
  min: number;
  max: number;
};
/** Clave: par no ordenado `${menor}|${mayor}` (orden alfabético). */
export type FxBands = ReadonlyMap<string, FxBand>;

/** Clave "A/B" = unidades de A por 1 B. */
export const DEFAULT_FX: Readonly<Record<string, FxBandConfig>> = {
  "CLP/USD": { min: 700, max: 1300 },
  "CLP/EUR": { min: 750, max: 1450 },
  "EUR/USD": { min: 0.8, max: 1.3 },
};

export function fxPairKey(a: string, b: string): string {
  return [a, b].sort().join("|");
}

const bandSchema = z
  .strictObject({
    min: z.number().finite().positive(),
    max: z.number().finite().positive(),
  })
  .refine((b) => b.min < b.max, "min debe ser menor que max");

export const fxConfigSchema = z
  .record(z.string().regex(/^[A-Z]{3}\/[A-Z]{3}$/, "usa el formato «CLP/USD»"), bandSchema)
  .superRefine((record, ctx) => {
    const seen = new Set<string>();
    for (const key of Object.keys(record)) {
      const [num, den] = key.split("/");
      if (num === den) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: `«${key}» compara una moneda consigo misma`,
        });
        continue;
      }
      const pk = fxPairKey(num, den);
      if (seen.has(pk)) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: `«${num}/${den}» y «${den}/${num}» son el mismo par; deja solo uno`,
        });
      }
      seen.add(pk);
    }
  });

function toBand(key: string, cfg: FxBandConfig): FxBand {
  const [numerator, denominator] = key.split("/");
  return { pair: key, numerator, denominator, min: cfg.min, max: cfg.max };
}

export function buildFxBands(overrides?: Record<string, FxBandConfig>): FxBands {
  const map = new Map<string, FxBand>();
  for (const [key, cfg] of Object.entries(DEFAULT_FX)) {
    const band = toBand(key, cfg);
    map.set(fxPairKey(band.numerator, band.denominator), band);
  }
  for (const [key, cfg] of Object.entries(overrides ?? {})) {
    const band = toBand(key, cfg);
    const pk = fxPairKey(band.numerator, band.denominator);
    map.delete(pk);
    map.set(pk, band);
  }
  return map;
}

export const DEFAULT_FX_BANDS: FxBands = buildFxBands();

export type ImpliedRate = { rate: number; pair: string; inBand: boolean };

/**
 * Tasa implícita entre dos montos en unidades menores. Usa floats: es una heurística de
 * comparación y no se guarda como dinero.
 */
export function impliedRate(
  bands: FxBands,
  a: { amountMinor: number; currency: string },
  b: { amountMinor: number; currency: string },
): ImpliedRate | null {
  if (a.currency === b.currency) return null;
  const band = bands.get(fxPairKey(a.currency, b.currency));
  if (!band) return null;
  const [num, den] = band.numerator === a.currency ? [a, b] : [b, a];
  const major = (x: { amountMinor: number; currency: string }) =>
    x.amountMinor / 10 ** displayExponent(x.currency);
  const rate = major(num) / major(den);
  if (!Number.isFinite(rate) || rate <= 0) return null;
  return { rate, pair: band.pair, inBand: rate >= band.min && rate <= band.max };
}

const rateFmt = new Intl.NumberFormat("es-CL", { maximumFractionDigits: 2 });

export function formatRate(r: { rate: number; pair: string }): string {
  return `${rateFmt.format(r.rate)} ${r.pair}`;
}

export const FX_HISTORY_DAYS = 180;
export const FX_HISTORY_MIN_COUNT = 3;
export const FX_HISTORY_TOLERANCE = 0.05;
/** Mediana de tasas de transferencias confirmadas: unidades de `lo` por 1 `hi` (lo < hi alfabético). */
export type FxHistoryEntry = { lo: string; hi: string; median: number; count: number };
export type FxHistory = readonly FxHistoryEntry[];

const CURRENCY_CODE_RE = /^[A-Z]{3}$/;

/** Fila SQL {lo, hi, median, n} → entrada; null si algo no es válido. */
export function mapFxHistoryRow(r: Record<string, unknown>): FxHistoryEntry | null {
  const { lo, hi } = r;
  if (typeof lo !== "string" || typeof hi !== "string") return null;
  if (!CURRENCY_CODE_RE.test(lo) || !CURRENCY_CODE_RE.test(hi) || lo >= hi) return null;
  const num = (v: unknown): number =>
    typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : Number.NaN;
  const median = num(r.median);
  const count = num(r.n);
  if (!Number.isFinite(median) || median <= 0) return null;
  if (!Number.isInteger(count) || count < 1) return null;
  return { lo, hi, median, count };
}

function historyEntry(
  history: FxHistory | undefined,
  a: string,
  b: string,
): FxHistoryEntry | null {
  if (!history) return null;
  const [lo, hi] = [a, b].sort();
  return history.find((h) => h.lo === lo && h.hi === hi) ?? null;
}

/**
 * Mediana orientada como la banda del par (unidades de band.numerator por 1 band.denominator), solo si
 * count >= FX_HISTORY_MIN_COUNT; null si no hay banda o historial suficiente.
 */
export function fxHistoryMedian(
  bands: FxBands,
  history: FxHistory | undefined,
  a: string,
  b: string,
): number | null {
  const band = bands.get(fxPairKey(a, b));
  if (!band) return null;
  const entry = historyEntry(history, a, b);
  if (!entry || entry.count < FX_HISTORY_MIN_COUNT) return null;
  return band.numerator === entry.lo ? entry.median : 1 / entry.median;
}

/**
 * Bandas con el par acotado a ±FX_HISTORY_TOLERANCE de la mediana, intersectado con la banda base; si la
 * intersección queda vacía (min >= max) se deja la base. Pares sin historial suficiente quedan igual.
 */
export function narrowFxBands(bands: FxBands, history: FxHistory | undefined): FxBands {
  const out = new Map<string, FxBand>();
  for (const [key, band] of bands) {
    const m = fxHistoryMedian(bands, history, band.numerator, band.denominator);
    if (m === null) {
      out.set(key, band);
      continue;
    }
    const min = Math.max(band.min, m * (1 - FX_HISTORY_TOLERANCE));
    const max = Math.min(band.max, m * (1 + FX_HISTORY_TOLERANCE));
    out.set(key, min < max ? { ...band, min, max } : band);
  }
  return out;
}
