// Motor de decisión de sincronización (bank-sync y formatos de banco web). Puro y determinista: no toca la base ni el banco.
// Precedencia por movimiento (la primera regla que aplica decide):
//   0 validación → review · 1 pendiente → skip:pending · 2 cuota > 1 → skip:installment ·
//   3 ya existe → skip:existing · 3m ya guardado por este proveedor con el mismo id en OTRA cuenta del lote → skip:existing (aviso; no mueve) · 3b marcado por el proveedor (reviewReason) → review ·
//   3s ya guardado por el mismo proveedor con otro id (sameSource; misma cuenta, fecha, monto y glosa; multiconjunto) → skip:existing ·
//   3c ya importado por otra vía del mismo banco (siblingSources) → skip:existing · 4 calza con uno sin enlazar → link:existing ·
//   4b adopción entre proveedores (abono de envío Wise ↔ banco destinatario) → link:existing (adoptado, sin escritura);
//      en Wise, si la llegada ya guardada es la pata `in` de una transferencia → skip:existing (#113) ·
//   5 transferencia dentro del lote (explícita → monto exacto o monto exacto entre monedas informado
//     (counterAmount) → entre monedas con tasa en banda; 1 a 1) → transfer. Entre monedas por banda: la salida
//     hasta 7 días antes o 1 después de la llegada (tarjeta de crédito: ±3); desempate por fecha y tasa cercana
//     a la mediana del historial ·
//   6 contraparte suelta en la base (monto exacto o counterAmount exacto, luego entre monedas con tasa en banda,
//     con la misma ventana y desempate) → convert:transfer (si la creó bank-sync) o review ·
//   7 resto → create (traspaso propio sin contraparte → review).
import { formatIsoDmy } from "../import.ts";
import { addDays, rangeDays } from "../periods.ts";
import { TRANSACTION_NOTE_MAX, isValidIsoDate } from "../transactions.ts";
import type { CategoryDecision } from "./categorize.ts";
import type { DateRange, ExternalAccount, ExternalMovement } from "./types.ts";
import { DEFAULT_FX_BANDS, formatRate, fxHistoryMedian, impliedRate, narrowFxBands } from "./fx.ts";
import type { FxBands, FxHistory } from "./fx.ts";
import { glosaKey, hasTransferHint, looksLikeWise, sameGlosa } from "./text.ts";
import type { ProviderId } from "./types.ts";
import { bankSyncSource, sourceLabel } from "../transaction-source.ts";

export const MATCH_WINDOW_DAYS = 3;
/** Entre monedas por banda: la salida puede ser hasta N días ANTES de la llegada (envíos internacionales). */
export const FX_WINDOW_BACK_DAYS = 7;
/** …o hasta N días DESPUÉS (fecha contable). */
export const FX_WINDOW_AHEAD_DAYS = 1;
/** Margen de `windowTxs` alrededor del rango (cubre la ventana más larga). */
export const WINDOW_TXS_PAD_DAYS = FX_WINDOW_BACK_DAYS;
export const WISE_SOURCE = "bank-sync:wise";
/** Sufijo del externalId de la pata `in` de Wise en una cuenta destinataria (web-classify.ts → recipientLeg). */
export const WISE_RECIPIENT_LEG_SUFFIX = ":target";
export const WISE_RECIPIENT_REF_PREFIX = "wise:recipient:";

export const REVIEW_CODES = [
  "invalid_amount",
  "out_of_range",
  "missing_id",
  "invalid_direction",
  "invalid_status",
  "duplicate_in_batch",
  "provider_flag",
  "link_ambiguous",
  "link_contested",
  "adopt_ambiguous",
  "adopt_contested",
  "transfer_ambiguous",
  "counterpart_ambiguous",
  "counterpart_manual",
  "counterpart_contested",
  "own_transfer_unmatched",
] as const;
export type ReviewCode = (typeof REVIEW_CODES)[number];
/** Códigos de validación: errores del proveedor o fuera de rango; no se persisten en la bandeja (#115). */
export const VALIDATION_REVIEW_CODES: readonly ReviewCode[] = [
  "invalid_amount",
  "out_of_range",
  "missing_id",
  "invalid_direction",
  "invalid_status",
  "duplicate_in_batch",
];

export type LinkedAccount = {
  externalRef: string;
  accountId: string;
  accountName: string;
  currency: string;
  external: ExternalAccount;
};
export type ExistingTx = {
  id: string;
  accountId: string;
  accountName: string;
  accountCurrency: string;
  type: "income" | "expense" | "transfer";
  transferDirection: "out" | "in" | null;
  amountMinor: number;
  occurredAt: string;
  externalId: string | null;
  /** `source` del movimiento (null = manual). */
  source: string | null;
  note: string | null;
  /** source de bank-sync Y cuelga de una importación de bank-sync (no un manual/Excel enlazado). */
  createdByBankSync: boolean;
  /** #110: en un grupo de reverso; nunca se convierte en transferencia. */
  reversed?: boolean;
  /** Tipo de la cuenta de moneytor; `credit_card` mantiene la ventana simétrica entre monedas. */
  accountType?: "bank" | "credit_card" | "cash" | "wallet" | "other";
};
export type SyncItem = {
  account: LinkedAccount;
  movement: ExternalMovement;
  /** Number(movement.amountMinor) ya validado; 0 si es inválido. */
  amountMinor: number;
};
export type SyncAction =
  | {
      kind: "skip:existing" | "skip:pending" | "skip:installment";
      item: SyncItem;
      reason: string;
      /** Paso 3c: ya importado por otra vía del mismo banco. */
      sibling?: { source: string; by: "glosa" | "monto" };
      /** Paso 3m: ya guardado por este proveedor en otra cuenta (#24). */
      elsewhere?: { accountName: string; occurredAt: string };
    }
  | { kind: "link:existing"; item: SyncItem; existing: ExistingTx; reason: string; adopted?: true }
  | { kind: "convert:transfer"; item: SyncItem; existing: ExistingTx; reason: string }
  | { kind: "transfer"; out: SyncItem; in: SyncItem; reason: string }
  | {
      kind: "create";
      item: SyncItem;
      type: "income" | "expense";
      category: CategoryDecision;
      note: string | null;
      reason: string;
    }
  | { kind: "review"; item: SyncItem; reason: string; code: ReviewCode; candidateIds: string[] };
export type SyncCounts = {
  create: number;
  link: number;
  /** Entradas adoptadas (paso 4b): ya guardadas por otro proveedor; no se escribe. */
  adopted: number;
  transfer: number;
  convert: number;
  skipExisting: number;
  skipPending: number;
  skipInstallment: number;
  review: number;
};
export type PlannedCreate = {
  accountId: string;
  currency: string;
  type: "income" | "expense";
  amountMinor: number;
  occurredAt: string;
  note: string | null;
  externalId: string;
  category: CategoryDecision;
};
export type PlannedLink = {
  transactionId: string;
  accountId: string;
  amountMinor: number;
  externalId: string;
};
export type PlannedTransferLeg = {
  accountId: string;
  currency: string;
  amountMinor: number;
  externalId: string;
};
export type PlannedTransfer = {
  out: PlannedTransferLeg;
  in: PlannedTransferLeg;
  occurredAt: string;
  note: string | null;
};
export type PlannedConversion = {
  existing: { transactionId: string; accountId: string; type: "income" | "expense"; amountMinor: number };
  newLeg: PlannedTransferLeg;
  /** Dirección de la pata nueva (= la del movimiento del banco); la existente toma la opuesta. */
  newDirection: "out" | "in";
};
export type SyncPlan = {
  actions: SyncAction[];
  creates: PlannedCreate[];
  links: PlannedLink[];
  transfers: PlannedTransfer[];
  conversions: PlannedConversion[];
  counts: SyncCounts;
};
export type PlanInput = {
  range: DateRange;
  includePending: boolean;
  items: { account: LinkedAccount; movement: ExternalMovement }[];
  /** `${accountId}|${externalId}` */
  existingExternalKeys: ReadonlySet<string>;
  /** TODAS las cuentas del usuario, occurred_at en `windowTxsRange(range)`. */
  windowTxs: ExistingTx[];
  categorize: (type: "income" | "expense", description: string) => CategoryDecision;
  /** Bandas de tipo de cambio para pares entre monedas (default DEFAULT_FX_BANDS). */
  fx?: FxBands;
  /** Medianas de transferencias entre monedas confirmadas del usuario (banda acotada y desempate); sin él, banda fija y desempate solo por fecha. */
  fxHistory?: FxHistory;
  /** Nombre del proveedor para el detalle «informado por …» (p. ej. "Wise"). */
  providerLabel?: string;
  /** Para la adopción entre proveedores (paso 4b); sin él no se adopta. */
  providerId?: ProviderId;
  /** Orígenes del MISMO banco por otra vía (p. ej. "import:santander-es" para bank-sync:santander-es). Paso 3c. */
  siblingSources?: readonly string[];
  /** `source` de este proveedor (p. ej. "bank-sync:santander-es") si sus ids no son estables entre sesiones. Paso 3s. */
  sameSource?: string;
};

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const ZERO = BigInt(0);
const CURRENCY_RE = /^[A-Z]{3}$/;

/** counterAmount válido del ítem (D-b) en number, o null. */
function counterOf(item: SyncItem): { amountMinor: number; currency: string } | null {
  const c = item.movement.counterAmount;
  if (
    !c ||
    typeof c.amountMinor !== "bigint" ||
    c.amountMinor <= ZERO ||
    c.amountMinor > MAX_SAFE ||
    typeof c.currency !== "string" ||
    !CURRENCY_RE.test(c.currency) ||
    c.currency === item.account.currency
  ) {
    return null;
  }
  return { amountMinor: Number(c.amountMinor), currency: c.currency };
}

function counterMatches(item: SyncItem, otherAmountMinor: number, otherCurrency: string): boolean {
  const c = counterOf(item);
  return c !== null && c.currency === otherCurrency && c.amountMinor === otherAmountMinor;
}

/** Días de diferencia (absoluta) entre dos fechas ISO. */
export function daysApart(a: string, b: string): number {
  const [start, end] = a <= b ? [a, b] : [b, a];
  return rangeDays({ start, end }) - 1;
}

/** Rango de `windowTxs` alrededor del rango pedido (cubre la ventana más larga). */
export function windowTxsRange(range: DateRange): DateRange {
  return {
    from: addDays(range.from, -WINDOW_TXS_PAD_DAYS),
    to: addDays(range.to, WINDOW_TXS_PAD_DAYS),
  };
}

/** Días desde la salida hasta la llegada (positivo = la salida es anterior). */
export function fxLag(outDate: string, inDate: string): number {
  return inDate >= outDate ? daysApart(outDate, inDate) : -daysApart(outDate, inDate);
}

/** ¿Par entre monedas por banda dentro de la ventana? Llegada a tarjeta de crédito → ±MATCH_WINDOW_DAYS simétrico. */
export function fxWindowOk(outDate: string, inDate: string, inIsCreditCard: boolean): boolean {
  const lag = fxLag(outDate, inDate);
  if (inIsCreditCard) return Math.abs(lag) <= MATCH_WINDOW_DAYS;
  return lag >= -FX_WINDOW_AHEAD_DAYS && lag <= FX_WINDOW_BACK_DAYS;
}

/** Rango de fecha para desempatar: 2·|lag| + (lag < 0 ? 1 : 0); menor es mejor. */
export function fxDateRank(outDate: string, inDate: string): number {
  const lag = fxLag(outDate, inDate);
  return 2 * Math.abs(lag) + (lag < 0 ? 1 : 0);
}

/** Glosa → nota (con "(N cuotas)" si es una compra en cuotas), recortada; null si queda vacía. */
export function buildNote(
  description: string,
  installments?: { current: number; total: number },
): string | null {
  let note = description.trim();
  if (installments && installments.total > 1) note = `${note} (${installments.total} cuotas)`.trim();
  if (note.length > TRANSACTION_NOTE_MAX) note = note.slice(0, TRANSACTION_NOTE_MAX).trim();
  return note === "" ? null : note;
}

type Entry = { item: SyncItem; order: string };

function typeLabel(t: ExistingTx["type"]): string {
  return t === "expense" ? "gasto" : t === "income" ? "ingreso" : "transferencia";
}

function compatible(item: SyncItem, tx: ExistingTx): boolean {
  if (item.movement.direction === "out") {
    return tx.type === "expense" || (tx.type === "transfer" && tx.transferDirection === "out");
  }
  return tx.type === "income" || (tx.type === "transfer" && tx.transferDirection === "in");
}

function sortKey(item: SyncItem): string {
  return `${item.movement.date}\u0000${item.account.accountName}\u0000${item.movement.externalId}\u0000${item.account.accountId}`;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Paso 4b: ¿el movimiento ya guardado por otro proveedor es el mismo abono que `item`?
 * (A) Santander (u otro banco) contra la pata `:target` que dejó Wise; (B) Wise en una cuenta destinataria
 * contra lo ya guardado por cualquier otro origen (bank-sync de otro banco, import de archivo `import:*`, o sin origen) (#113). Misma cuenta de moneytor, monto exacto, ±3 días y tipo compatible.
 */
export function isBridgeAdoption(
  providerId: ProviderId | undefined,
  item: SyncItem,
  tx: ExistingTx,
): boolean {
  if (providerId === undefined || item.movement.direction !== "in") return false;
  if (
    tx.accountId !== item.account.accountId ||
    tx.externalId === null ||
    tx.amountMinor !== item.amountMinor ||
    daysApart(tx.occurredAt, item.movement.date) > MATCH_WINDOW_DAYS ||
    !compatible(item, tx)
  ) {
    return false;
  }
  if (providerId !== "wise") {
    return tx.source === WISE_SOURCE && tx.externalId.endsWith(WISE_RECIPIENT_LEG_SUFFIX);
  }
  return item.account.externalRef.startsWith(WISE_RECIPIENT_REF_PREFIX) && tx.source !== WISE_SOURCE;
}

export function planSync(input: PlanInput): SyncPlan {
  const { range } = input;
  const baseFx = input.fx ?? DEFAULT_FX_BANDS;
  const fx = narrowFxBands(baseFx, input.fxHistory);
  /** Distancia relativa de la tasa a la mediana del historial (0 si no hay historial suficiente). */
  const rateDist = (r: { rate: number }, a: string, b: string): number => {
    const m = fxHistoryMedian(baseFx, input.fxHistory, a, b);
    return m === null ? 0 : Math.abs(r.rate - m) / m;
  };
  const EPS = 1e-9;
  type Ranked = { rank: number; rateDist: number };
  const better = (x: Ranked, y: Ranked): boolean =>
    x.rank < y.rank || (x.rank === y.rank && x.rateDist < y.rateDist - EPS);
  const counterMotive = `monto exacto entre monedas (informado por ${input.providerLabel ?? "el proveedor"})`;
  const decided = new Map<Entry, SyncAction>();

  const entries: Entry[] = input.items
    .map(({ account, movement }) => {
      const amountOk =
        typeof movement.amountMinor === "bigint" &&
        movement.amountMinor > ZERO &&
        movement.amountMinor <= MAX_SAFE;
      const item: SyncItem = {
        account,
        movement,
        amountMinor: amountOk ? Number(movement.amountMinor) : 0,
      };
      return { item, order: sortKey(item) };
    })
    .sort((a, b) => cmp(a.order, b.order));

  // Pasos 0-3.
  let pending: Entry[] = [];
  const seen = new Set<string>();
  // Paso 3m (#24): mismo externalId (único en el lote) ya guardado por este proveedor en otra cuenta del lote.
  const idCount = new Map<string, number>();
  const elsewhereById = new Map<string, ExistingTx>();
  if (input.providerId !== undefined) {
    const ownSource = bankSyncSource(input.providerId);
    for (const { movement } of input.items) {
      if (movement.externalId) idCount.set(movement.externalId, (idCount.get(movement.externalId) ?? 0) + 1);
    }
    const batchAccounts = new Set(input.items.map((i) => i.account.accountId));
    const candidates = input.windowTxs
      .filter((tx) => tx.source === ownSource && tx.externalId !== null && batchAccounts.has(tx.accountId))
      .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    for (const tx of candidates) {
      if (tx.externalId !== null && !elsewhereById.has(tx.externalId)) elsewhereById.set(tx.externalId, tx);
    }
  }
  for (const entry of entries) {
    const { item } = entry;
    const m = item.movement;
    const review = (code: ReviewCode, reason: string) =>
      decided.set(entry, { kind: "review", item, reason, code, candidateIds: [] });
    if (item.amountMinor <= 0) {
      review("invalid_amount", "Monto inválido");
      continue;
    }
    if (!isValidIsoDate(m.date) || m.date < range.from || m.date > range.to) {
      review("out_of_range", "Fecha fuera del rango pedido");
      continue;
    }
    if (!m.externalId) {
      review("missing_id", "Movimiento sin identificador");
      continue;
    }
    if (m.direction !== "in" && m.direction !== "out") {
      review("invalid_direction", "Dirección inválida");
      continue;
    }
    if (m.status !== "posted" && m.status !== "pending") {
      review("invalid_status", "Estado inválido");
      continue;
    }
    if (m.status === "pending" && !input.includePending) {
      decided.set(entry, {
        kind: "skip:pending",
        item,
        reason: "Pendiente (usa --include-pending para incluirlo)",
      });
      continue;
    }
    if (m.installments && m.installments.current > 1) {
      decided.set(entry, {
        kind: "skip:installment",
        item,
        reason: `Cuota ${m.installments.current}/${m.installments.total}: la compra se registra completa en su fecha`,
      });
      continue;
    }
    const key = `${item.account.accountId}|${m.externalId}`;
    if (input.existingExternalKeys.has(key)) {
      decided.set(entry, { kind: "skip:existing", item, reason: "Ya está en moneytor" });
      continue;
    }
    if (idCount.get(m.externalId) === 1) {
      const tx = elsewhereById.get(m.externalId);
      if (tx && tx.accountId !== item.account.accountId) {
        decided.set(entry, {
          kind: "skip:existing",
          item,
          reason: `Ya está en moneytor en otra cuenta («${tx.accountName}», ${formatIsoDmy(tx.occurredAt)}); si corresponde a esta cuenta, elimínalo o muévelo en la app y vuelve a correr`,
          elsewhere: { accountName: tx.accountName, occurredAt: tx.occurredAt },
        });
        continue;
      }
    }
    if (seen.has(key)) {
      review("duplicate_in_batch", "Identificador repetido en el lote (revisa el proveedor)");
      continue;
    }
    seen.add(key);
    if (typeof m.reviewReason === "string" && m.reviewReason.trim() !== "") {
      review("provider_flag", m.reviewReason.trim());
      continue;
    }
    pending.push(entry);
  }

  // Paso 3s: ya guardado por el MISMO proveedor con otro id (ids inestables entre sesiones). Multiconjunto. No escribe.
  if (input.sameSource) {
    const batchKeys = new Set(
      input.items.map(({ account, movement }) => `${account.accountId}|${movement.externalId}`),
    );
    const pool = input.windowTxs.filter(
      (tx) =>
        tx.source === input.sameSource &&
        tx.externalId !== null &&
        !batchKeys.has(`${tx.accountId}|${tx.externalId}`),
    );
    type Pair = { entry: Entry; tx: ExistingTx; glosa: boolean };
    const pairs: Pair[] = [];
    for (const entry of pending) {
      const { item } = entry;
      const itemKey = glosaKey(buildNote(item.movement.description));
      for (const tx of pool) {
        if (
          tx.accountId !== item.account.accountId ||
          tx.occurredAt !== item.movement.date ||
          tx.amountMinor !== item.amountMinor ||
          !compatible(item, tx)
        ) {
          continue;
        }
        const txKey = glosaKey(tx.note);
        const glosa = txKey !== "" && txKey === itemKey;
        if (!glosa && tx.type !== "transfer") continue;
        pairs.push({ entry, tx, glosa });
      }
    }
    pairs.sort(
      (a, b) =>
        Number(b.glosa) - Number(a.glosa) || cmp(a.entry.order, b.entry.order) || cmp(a.tx.id, b.tx.id),
    );
    const usedEntries = new Set<Entry>();
    const usedTxs = new Set<string>();
    for (const { entry, tx } of pairs) {
      if (usedEntries.has(entry) || usedTxs.has(tx.id)) continue;
      usedEntries.add(entry);
      usedTxs.add(tx.id);
      decided.set(entry, {
        kind: "skip:existing",
        item: entry.item,
        reason: `Ya está en moneytor (el banco cambió su identificador; mismo movimiento del ${formatIsoDmy(tx.occurredAt)})`,
      });
    }
    pending = pending.filter((e) => !usedEntries.has(e));
  }

  // Paso 3c: ya importado por otra vía del mismo banco (siblingSources). No escribe.
  {
    const siblings = new Set(input.siblingSources ?? []);
    if (siblings.size > 0) {
      type Pair = { entry: Entry; tx: ExistingTx; glosa: boolean; days: number };
      const pairs: Pair[] = [];
      const candidates = input.windowTxs.filter(
        (tx) => tx.source !== null && siblings.has(tx.source) && tx.externalId !== null,
      );
      for (const entry of pending) {
        const { item } = entry;
        for (const tx of candidates) {
          if (
            tx.accountId !== item.account.accountId ||
            tx.amountMinor !== item.amountMinor ||
            !compatible(item, tx)
          ) {
            continue;
          }
          const days = daysApart(tx.occurredAt, item.movement.date);
          if (days > MATCH_WINDOW_DAYS) continue;
          const glosa = sameGlosa(item.movement.description, tx.note);
          if (!glosa && (tx.occurredAt < range.from || tx.occurredAt > range.to)) continue;
          pairs.push({ entry, tx, glosa, days });
        }
      }
      pairs.sort(
        (a, b) =>
          Number(b.glosa) - Number(a.glosa) ||
          a.days - b.days ||
          cmp(a.entry.order, b.entry.order) ||
          cmp(a.tx.occurredAt, b.tx.occurredAt) ||
          cmp(a.tx.id, b.tx.id),
      );
      const usedEntries = new Set<Entry>();
      const usedTxs = new Set<string>();
      for (const { entry, tx, glosa } of pairs) {
        if (usedEntries.has(entry) || usedTxs.has(tx.id) || tx.source === null) continue;
        usedEntries.add(entry);
        usedTxs.add(tx.id);
        decided.set(entry, {
          kind: "skip:existing",
          item: entry.item,
          reason:
            `Ya está en moneytor: lo importó ${sourceLabel(tx.source) ?? tx.source} (${formatIsoDmy(tx.occurredAt)})` +
            (glosa ? "" : "; calza por monto y fecha (glosa distinta)"),
          sibling: { source: tx.source, by: glosa ? "glosa" : "monto" },
        });
      }
      pending = pending.filter((e) => !usedEntries.has(e));
    }
  }

  // Paso 4: enlazar con movimientos existentes sin enlace.
  const txSorted = [...input.windowTxs].sort(
    (a, b) => cmp(a.occurredAt, b.occurredAt) || cmp(a.id, b.id),
  );
  const candidatesOf = (item: SyncItem): ExistingTx[] =>
    txSorted.filter(
      (tx) =>
        tx.accountId === item.account.accountId &&
        tx.externalId === null &&
        tx.amountMinor === item.amountMinor &&
        daysApart(tx.occurredAt, item.movement.date) <= MATCH_WINDOW_DAYS &&
        compatible(item, tx),
    );
  const claims = new Map<string, Entry[]>();
  const claimTx = new Map<string, ExistingTx>();
  const afterLink: Entry[] = [];
  for (const entry of pending) {
    const cands = candidatesOf(entry.item);
    if (cands.length === 0) {
      afterLink.push(entry);
    } else if (cands.length > 1) {
      decided.set(entry, {
        kind: "review",
        code: "link_ambiguous",
        candidateIds: cands.map((c) => c.id),
        item: entry.item,
        reason: `Hay ${cands.length} movimientos sin enlazar que calzan (fechas ${cands
          .map((c) => formatIsoDmy(c.occurredAt))
          .join(", ")}); enlázalo a mano o borra el sobrante`,
      });
    } else {
      const tx = cands[0];
      claimTx.set(tx.id, tx);
      claims.set(tx.id, [...(claims.get(tx.id) ?? []), entry]);
    }
  }
  const linkedIds = new Set<string>();
  for (const [txId, claimants] of claims) {
    const tx = claimTx.get(txId)!;
    if (claimants.length === 1) {
      linkedIds.add(txId);
      decided.set(claimants[0], {
        kind: "link:existing",
        item: claimants[0].item,
        existing: tx,
        reason: `Coincide con el ${typeLabel(tx.type)} del ${formatIsoDmy(tx.occurredAt)} sin enlazar`,
      });
    } else {
      for (const c of claimants) {
        decided.set(c, {
          kind: "review",
          code: "link_contested",
          candidateIds: [tx.id],
          item: c.item,
          reason: `Varios movimientos del banco calzan con el mismo movimiento existente del ${formatIsoDmy(tx.occurredAt)}`,
        });
      }
    }
  }
  pending = afterLink;

  // Paso 4b: adopción entre proveedores (no escribe; no marca el tx como enlazado).
  {
    const adoptClaims = new Map<string, Entry[]>();
    const adoptTx = new Map<string, ExistingTx>();
    const afterAdopt: Entry[] = [];
    for (const entry of pending) {
      const cands = txSorted.filter((tx) => isBridgeAdoption(input.providerId, entry.item, tx));
      if (cands.length === 0) {
        afterAdopt.push(entry);
      } else if (cands.length > 1) {
        decided.set(entry, {
          kind: "review",
          code: "adopt_ambiguous",
          candidateIds: cands.map((c) => c.id),
          item: entry.item,
          reason: `Hay ${cands.length} movimientos ya guardados por otro proveedor que calzan (fechas ${cands
            .map((c) => formatIsoDmy(c.occurredAt))
            .join(", ")}); revísalo en la app (no se modificó)`,
        });
      } else {
        adoptTx.set(cands[0].id, cands[0]);
        adoptClaims.set(cands[0].id, [...(adoptClaims.get(cands[0].id) ?? []), entry]);
      }
    }
    for (const [txId, claimants] of adoptClaims) {
      const tx = adoptTx.get(txId)!;
      if (claimants.length === 1 && input.providerId === "wise" && tx.type === "transfer") {
        decided.set(claimants[0], {
          kind: "skip:existing",
          item: claimants[0].item,
          reason: `Ya está en moneytor como la pata de entrada de la transferencia del ${formatIsoDmy(tx.occurredAt)} (la guardó ${sourceLabel(tx.source) ?? "otro origen"}); no se crea otro ni se escribe nada`,
        });
      } else if (claimants.length === 1) {
        decided.set(claimants[0], {
          kind: "link:existing",
          adopted: true,
          item: claimants[0].item,
          existing: tx,
          reason: `Adoptado: ya está en moneytor como el ${typeLabel(tx.type)} del ${formatIsoDmy(tx.occurredAt)} (lo guardó ${sourceLabel(tx.source) ?? "otro proveedor"}); no se crea otro ni se escribe nada`,
        });
      } else {
        for (const c of claimants) {
          decided.set(c, {
            kind: "review",
            code: "adopt_contested",
            candidateIds: [tx.id],
            item: c.item,
            reason: `Varios movimientos del banco calzan con el mismo movimiento ya guardado del ${formatIsoDmy(tx.occurredAt)}`,
          });
        }
      }
    }
    pending = afterAdopt;
  }

  // Paso 5: transferencias dentro del lote.
  const hint = (e: Entry) =>
    e.item.movement.ownTransfer === true || hasTransferHint(e.item.movement.description);
  const sameCurrency = (a: Entry, b: Entry) => a.item.account.currency === b.item.account.currency;

  type Tier = 0 | 1 | 2; // 0 explícita · 1 monto exacto (misma moneda o counterAmount) · 2 banda
  type Edge = {
    out: Entry;
    in: Entry;
    tier: Tier;
    motive: string;
    days: number;
    rank: number;
    rateDist: number;
  };
  const explicitLink = (a: Entry, b: Entry) =>
    a.item.movement.externalId === b.item.movement.externalId ||
    a.item.movement.counterparty?.accountRef === b.item.account.externalRef ||
    b.item.movement.counterparty?.accountRef === a.item.account.externalRef;
  // `a` es la salida y `b` la llegada.
  function edgeOf(
    a: Entry,
    b: Entry,
  ): { tier: Tier; motive: string; rank: number; rateDist: number } | null {
    if (a.item.account.accountId === b.item.account.accountId) return null;
    const near = daysApart(a.item.movement.date, b.item.movement.date) <= MATCH_WINDOW_DAYS;
    if (near && explicitLink(a, b) && (!sameCurrency(a, b) || a.item.amountMinor === b.item.amountMinor)) {
      return { tier: 0, motive: "referencia del banco", rank: 0, rateDist: 0 };
    }
    if (
      near &&
      !sameCurrency(a, b) &&
      ((counterMatches(a.item, b.item.amountMinor, b.item.account.currency) && hint(b)) ||
        (counterMatches(b.item, a.item.amountMinor, a.item.account.currency) && hint(a)))
    ) {
      return { tier: 1, motive: counterMotive, rank: 0, rateDist: 0 };
    }
    if (sameCurrency(a, b)) {
      return near && a.item.amountMinor === b.item.amountMinor && (hint(a) || hint(b))
        ? { tier: 1, motive: "monto exacto", rank: 0, rateDist: 0 }
        : null;
    }
    if (!(hint(a) && hint(b))) return null;
    if (!fxWindowOk(a.item.movement.date, b.item.movement.date, b.item.account.external.kind === "credit_card")) {
      return null;
    }
    const r = impliedRate(
      fx,
      { amountMinor: a.item.amountMinor, currency: a.item.account.currency },
      { amountMinor: b.item.amountMinor, currency: b.item.account.currency },
    );
    return r?.inBand
      ? {
          tier: 2,
          motive: `entre monedas, tasa ${formatRate(r)}`,
          rank: fxDateRank(a.item.movement.date, b.item.movement.date),
          rateDist: rateDist(r, a.item.account.currency, b.item.account.currency),
        }
      : null;
  }

  const outs = pending.filter((e) => e.item.movement.direction === "out");
  const ins = pending.filter((e) => e.item.movement.direction === "in");
  const edges: Edge[] = [];
  for (const o of outs) {
    for (const i of ins) {
      const e = edgeOf(o, i);
      if (e) {
        edges.push({
          out: o,
          in: i,
          ...e,
          days: daysApart(o.item.movement.date, i.item.movement.date),
        });
      }
    }
  }
  const assigned = new Set<Entry>();
  // Aristas con lo que queda libre; un movimiento solo usa su nivel más alto disponible.
  const effective = (): Edge[] => {
    const live = edges.filter((e) => !assigned.has(e.out) && !assigned.has(e.in));
    const best = new Map<Entry, Tier>();
    for (const e of live) {
      for (const x of [e.out, e.in]) {
        const cur = best.get(x);
        if (cur === undefined || e.tier < cur) best.set(x, e.tier);
      }
    }
    return live.filter((e) => best.get(e.out) === e.tier && best.get(e.in) === e.tier);
  };

  const transferPairs: Edge[] = [];
  const take = (e: Edge) => {
    transferPairs.push(e);
    assigned.add(e.out);
    assigned.add(e.in);
  };
  // Asigna las aristas del nivel `t` que son únicas para ambos extremos; true si asignó alguna.
  const assignUnique = (t: Tier): boolean => {
    const eff = effective().filter((e) => e.tier === t);
    const count = new Map<Entry, number>();
    for (const e of eff) {
      count.set(e.out, (count.get(e.out) ?? 0) + 1);
      count.set(e.in, (count.get(e.in) ?? 0) + 1);
    }
    const unique = eff.filter((e) => count.get(e.out) === 1 && count.get(e.in) === 1);
    unique.sort((x, y) => x.days - y.days || cmp(x.out.order, y.out.order) || cmp(x.in.order, y.in.order));
    for (const e of unique) take(e);
    return unique.length > 0;
  };
  assignUnique(0);
  assignUnique(1);
  // Nivel 2 (banda): además de los únicos, desempate por el mejor mutuo estricto (fecha, luego tasa).
  for (;;) {
    if (assignUnique(2)) continue;
    const eff = effective().filter((e) => e.tier === 2);
    const mutual = eff.filter((e) =>
      eff.every((f) => f === e || (f.out !== e.out && f.in !== e.in) || better(e, f)),
    );
    if (mutual.length === 0) break;
    mutual.sort((x, y) => cmp(x.out.order, y.out.order) || cmp(x.in.order, y.in.order));
    for (const e of mutual) take(e);
  }
  {
    const partnersOf = new Map<Entry, Entry[]>();
    for (const e of effective()) {
      partnersOf.set(e.out, [...(partnersOf.get(e.out) ?? []), e.in]);
      partnersOf.set(e.in, [...(partnersOf.get(e.in) ?? []), e.out]);
    }
    const ambiguous = new Set<Entry>();
    for (const [entry, list] of partnersOf) {
      list.sort((x, y) => cmp(x.order, y.order));
      if (list.length >= 2) {
        ambiguous.add(entry);
        for (const o of list) ambiguous.add(o);
      }
    }
    for (const entry of ambiguous) {
      decided.set(entry, {
        kind: "review",
        code: "transfer_ambiguous",
        candidateIds: [],
        item: entry.item,
        reason: `Varias posibles contrapartes de transferencia: ${partnersOf
          .get(entry)!
          .map((o) => `«${o.item.account.accountName}» ${formatIsoDmy(o.item.movement.date)}`)
          .join(", ")}`,
      });
    }
    pending = pending.filter((e) => !assigned.has(e) && !ambiguous.has(e));
  }
  for (const e of transferPairs) {
    decided.set(e.out, {
      kind: "transfer",
      out: e.out.item,
      in: e.in.item,
      reason: `Pago o traspaso entre tus cuentas «${e.out.item.account.accountName}» → «${e.in.item.account.accountName}» · ${e.motive}`,
    });
  }

  // Paso 6: contraparte suelta ya existente en otra cuenta (D9).
  const afterLoose: Entry[] = [];
  const convTaken = new Set<string>(); // tx reclamadas en una fase anterior
  const convertReason = (item: SyncItem, tx: ExistingTx, motive: string): string => {
    const [outName, inName] =
      item.movement.direction === "in"
        ? [tx.accountName, item.account.accountName]
        : [item.account.accountName, tx.accountName];
    return `Convierte el ${typeLabel(tx.type)} del ${formatIsoDmy(tx.occurredAt)} en «${tx.accountName}» (creado por bank-sync) en transferencia «${outName}» → «${inName}» · ${motive}`;
  };
  const manualReason = (tx: ExistingTx): string =>
    `La otra pata parece ser el ${typeLabel(tx.type)} del ${formatIsoDmy(tx.occurredAt)} en «${tx.accountName}», que no creó bank-sync (manual o Excel); en la app usa «Convertir en transferencia» sobre ese movimiento (no se modificó).`;
  const contestedReason = (tx: ExistingTx): string =>
    `Varios movimientos del banco calzan con el mismo ${typeLabel(tx.type)} del ${formatIsoDmy(tx.occurredAt)} en «${tx.accountName}»; revísalo en la app (no se modificó).`;

  // Fase exacta: monto exacto o counterAmount exacto, ventana simétrica ±3.
  function exactConvPhase(entries: Entry[]): Entry[] {
    const rest: Entry[] = [];
    const convClaims = new Map<string, Entry[]>();
    const convTx = new Map<string, ExistingTx>();
    const motiveOf = new Map<string, string>();
    for (const entry of entries) {
      const { item } = entry;
      const wantedType = item.movement.direction === "out" ? "income" : "expense";
      const motives = new Map<string, string>();
      // Nunca propone patas de transferencias (`type` es income/expense).
      const cands = txSorted.filter((tx) => {
        if (
          tx.reversed === true ||
          tx.type !== wantedType ||
          tx.accountId === item.account.accountId ||
          daysApart(tx.occurredAt, item.movement.date) > MATCH_WINDOW_DAYS ||
          linkedIds.has(tx.id) ||
          convTaken.has(tx.id)
        ) {
          return false;
        }
        if (tx.accountCurrency === item.account.currency && tx.amountMinor === item.amountMinor) {
          motives.set(tx.id, "monto exacto");
          return true;
        }
        if (
          counterMatches(item, tx.amountMinor, tx.accountCurrency) &&
          hasTransferHint(tx.note ?? "")
        ) {
          motives.set(tx.id, counterMotive);
          return true;
        }
        return false;
      });
      if (cands.length === 0) {
        rest.push(entry);
      } else if (cands.length > 1) {
        decided.set(entry, {
          kind: "review",
          code: "counterpart_ambiguous",
          candidateIds: cands.map((c) => c.id),
          item,
          reason: `Varias posibles contrapartes ya guardadas: ${cands
            .map((c) => `${typeLabel(c.type)} del ${formatIsoDmy(c.occurredAt)} en «${c.accountName}»`)
            .join(", ")}; revísalo en la app (no se modificó).`,
        });
      } else if (!cands[0].createdByBankSync) {
        const c = cands[0];
        convTaken.add(c.id);
        decided.set(entry, {
          kind: "review",
          code: "counterpart_manual",
          candidateIds: [c.id],
          item,
          reason: manualReason(c),
        });
      } else {
        const c = cands[0];
        convTx.set(c.id, c);
        motiveOf.set(c.id, motives.get(c.id)!);
        convClaims.set(c.id, [...(convClaims.get(c.id) ?? []), entry]);
      }
    }
    for (const [txId, claimants] of convClaims) {
      const tx = convTx.get(txId)!;
      convTaken.add(txId);
      if (claimants.length === 1) {
        const entry = claimants[0];
        decided.set(entry, {
          kind: "convert:transfer",
          item: entry.item,
          existing: tx,
          reason: convertReason(entry.item, tx, motiveOf.get(txId)!),
        });
      } else {
        for (const entry of claimants) {
          decided.set(entry, {
            kind: "review",
            code: "counterpart_contested",
            candidateIds: [tx.id],
            item: entry.item,
            reason: contestedReason(tx),
          });
        }
      }
    }
    return rest;
  }

  // Fase entre monedas por banda: ventana direccional (D1/D2) y desempate (D4).
  type ConvEdge = { entry: Entry; tx: ExistingTx; motive: string; rank: number; rateDist: number };
  function fxConvPhase(entries: Entry[]): Entry[] {
    const all: ConvEdge[] = [];
    for (const entry of entries) {
      const { item } = entry;
      const isIn = item.movement.direction === "in";
      const wantedType = isIn ? "expense" : "income";
      for (const tx of txSorted) {
        if (
          tx.reversed === true ||
          tx.type !== wantedType ||
          tx.accountId === item.account.accountId ||
          linkedIds.has(tx.id) ||
          convTaken.has(tx.id) ||
          tx.accountCurrency === item.account.currency ||
          !hasTransferHint(tx.note ?? "")
        ) {
          continue;
        }
        const outDate = isIn ? tx.occurredAt : item.movement.date;
        const inDate = isIn ? item.movement.date : tx.occurredAt;
        const inIsCreditCard = isIn
          ? item.account.external.kind === "credit_card"
          : tx.accountType === "credit_card";
        if (!fxWindowOk(outDate, inDate, inIsCreditCard)) continue;
        const r = impliedRate(
          fx,
          { amountMinor: item.amountMinor, currency: item.account.currency },
          { amountMinor: tx.amountMinor, currency: tx.accountCurrency },
        );
        if (!r?.inBand) continue;
        all.push({
          entry,
          tx,
          motive: `entre monedas, tasa ${formatRate(r)}`,
          rank: fxDateRank(outDate, inDate),
          rateDist: rateDist(r, item.account.currency, tx.accountCurrency),
        });
      }
    }

    const doneEntries = new Set<Entry>();
    const doneTxs = new Set<string>();
    const live = () => all.filter((e) => !doneEntries.has(e.entry) && !doneTxs.has(e.tx.id));
    for (;;) {
      const l = live();
      const byEntry = new Map<Entry, number>();
      const byTx = new Map<string, number>();
      for (const e of l) {
        byEntry.set(e.entry, (byEntry.get(e.entry) ?? 0) + 1);
        byTx.set(e.tx.id, (byTx.get(e.tx.id) ?? 0) + 1);
      }
      let chosen = l.filter((e) => byEntry.get(e.entry) === 1 && byTx.get(e.tx.id) === 1);
      if (chosen.length === 0) {
        chosen = l.filter((e) =>
          l.every((f) => f === e || (f.entry !== e.entry && f.tx.id !== e.tx.id) || better(e, f)),
        );
      }
      if (chosen.length === 0) break;
      for (const e of chosen) {
        doneEntries.add(e.entry);
        doneTxs.add(e.tx.id);
        convTaken.add(e.tx.id);
        if (e.tx.createdByBankSync) {
          decided.set(e.entry, {
            kind: "convert:transfer",
            item: e.entry.item,
            existing: e.tx,
            reason: convertReason(e.entry.item, e.tx, e.motive),
          });
        } else {
          decided.set(e.entry, {
            kind: "review",
            code: "counterpart_manual",
            candidateIds: [e.tx.id],
            item: e.entry.item,
            reason: manualReason(e.tx),
          });
        }
      }
    }

    // Lo que queda con aristas vivas es un empate real; sin aristas vivas sigue al paso 7.
    const rest: Entry[] = [];
    const l = live();
    for (const entry of entries) {
      if (doneEntries.has(entry)) continue;
      const mine = l.filter((e) => e.entry === entry);
      if (mine.length === 0) {
        rest.push(entry);
      } else if (mine.length > 1) {
        decided.set(entry, {
          kind: "review",
          code: "counterpart_ambiguous",
          candidateIds: mine.map((e) => e.tx.id),
          item: entry.item,
          reason: `Varias posibles contrapartes ya guardadas: ${mine
            .map((e) => `${typeLabel(e.tx.type)} del ${formatIsoDmy(e.tx.occurredAt)} en «${e.tx.accountName}»`)
            .join(", ")}; revísalo en la app (no se modificó).`,
        });
      } else {
        const tx = mine[0].tx;
        convTaken.add(tx.id);
        decided.set(entry, {
          kind: "review",
          code: "counterpart_contested",
          candidateIds: [tx.id],
          item: entry.item,
          reason: contestedReason(tx),
        });
      }
    }
    return rest;
  }
  afterLoose.push(...pending.filter((e) => !hint(e)));
  const afterExact = exactConvPhase(pending.filter(hint));
  afterLoose.push(...fxConvPhase(afterExact));

  // Paso 7: crear (o revisar un traspaso propio sin la otra pata).
  for (const entry of afterLoose) {
    const { item } = entry;
    const m = item.movement;
    const type = m.direction === "out" ? "expense" : "income";
    const wiseTip =
      m.direction === "in" &&
      input.providerId !== "wise" &&
      counterOf(item) === null &&
      looksLikeWise(m.description);
    const tip = wiseTip
      ? " · Parece un envío de Wise: corre «pnpm bank-sync wise» para el mismo rango antes y repite, así se empareja por el monto exacto."
      : "";
    if (m.ownTransfer === true) {
      decided.set(entry, {
        kind: "review",
        code: "own_transfer_unmatched",
        candidateIds: [],
        item,
        reason: `Traspaso entre tus cuentas (la glosa nombra al titular) sin la otra pata en moneytor: sincroniza o importa la otra cuenta para el mismo rango y repite, o resuélvelo en «Por revisar». No se creó como ${type === "income" ? "ingreso" : "gasto"}.${tip}`,
      });
      continue;
    }
    const category = input.categorize(type, m.description);
    decided.set(entry, {
      kind: "create",
      item,
      type,
      category,
      note: buildNote(m.description, m.installments),
      reason: `Nuevo · categoría «${category.name}» (${category.via})${tip}`,
    });
  }

  // Paso 8: salida.
  const dateOf = (a: SyncAction) =>
    a.kind === "transfer" ? a.out.movement.date : a.item.movement.date;
  const orderOf = (a: SyncAction) => sortKey(a.kind === "transfer" ? a.out : a.item);
  const actions = [...decided.values()].sort(
    (a, b) => cmp(dateOf(a), dateOf(b)) || cmp(orderOf(a), orderOf(b)),
  );

  const counts: SyncCounts = {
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
  const creates: PlannedCreate[] = [];
  const links: PlannedLink[] = [];
  const transfers: PlannedTransfer[] = [];
  const conversions: PlannedConversion[] = [];
  for (const a of actions) {
    switch (a.kind) {
      case "create":
        counts.create++;
        creates.push({
          accountId: a.item.account.accountId,
          currency: a.item.account.currency,
          type: a.type,
          amountMinor: a.item.amountMinor,
          occurredAt: a.item.movement.date,
          note: a.note,
          externalId: a.item.movement.externalId,
          category: a.category,
        });
        break;
      case "link:existing":
        if (a.adopted) {
          counts.adopted++;
          break;
        }
        counts.link++;
        links.push({
          transactionId: a.existing.id,
          accountId: a.item.account.accountId,
          amountMinor: a.item.amountMinor,
          externalId: a.item.movement.externalId,
        });
        break;
      case "transfer":
        counts.transfer++;
        transfers.push({
          out: {
            accountId: a.out.account.accountId,
            currency: a.out.account.currency,
            amountMinor: a.out.amountMinor,
            externalId: a.out.movement.externalId,
          },
          in: {
            accountId: a.in.account.accountId,
            currency: a.in.account.currency,
            amountMinor: a.in.amountMinor,
            externalId: a.in.movement.externalId,
          },
          occurredAt: a.out.movement.date,
          note: buildNote(a.out.movement.description),
        });
        break;
      case "convert:transfer":
        counts.convert++;
        conversions.push({
          existing: {
            transactionId: a.existing.id,
            accountId: a.existing.accountId,
            type: a.existing.type as "income" | "expense",
            amountMinor: a.existing.amountMinor,
          },
          newLeg: {
            accountId: a.item.account.accountId,
            currency: a.item.account.currency,
            amountMinor: a.item.amountMinor,
            externalId: a.item.movement.externalId,
          },
          newDirection: a.item.movement.direction,
        });
        break;
      case "skip:existing":
        counts.skipExisting++;
        break;
      case "skip:pending":
        counts.skipPending++;
        break;
      case "skip:installment":
        counts.skipInstallment++;
        break;
      case "review":
        counts.review++;
        break;
    }
  }
  return { actions, creates, links, transfers, conversions, counts };
}
