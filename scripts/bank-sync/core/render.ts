// Render de texto (tabla, resumen, revisiones, cuentas sin enlace). Puro: devuelve strings.
// La salida pasa por el scrubber de secretos antes de imprimirse (writeOut en run.ts).
import { formatIsoDmy } from "../../../src/lib/import.ts";
import { formatMoney } from "../../../src/lib/money.ts";
import { UNCATEGORIZED_CATEGORY_NAME } from "./categorize.ts";
import type { SyncAction, SyncCounts, SyncPlan } from "./engine.ts";
import type { ExternalAccount, ProviderNote } from "./provider.ts";
import { sourceLabel } from "../../../src/lib/transaction-source.ts";

const GLOSA_MAX = 38;

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

function signed(direction: "in" | "out", amount: number, currency: string): string {
  return `${direction === "out" ? "−" : "+"}${formatMoney(amount, currency)}`;
}

type Row = { action: string; date: string; account: string; amount: string; glosa: string; detail: string };

function rowOf(a: SyncAction): Row {
  if (a.kind === "transfer") {
    const out = signed("out", a.out.amountMinor, a.out.account.currency);
    const amount =
      a.out.account.currency !== a.in.account.currency
        ? `${out} → ${signed("in", a.in.amountMinor, a.in.account.currency)}`
        : out;
    return {
      action: a.kind,
      date: formatIsoDmy(a.out.movement.date),
      account: `${a.out.account.accountName} → ${a.in.account.accountName}`,
      amount,
      glosa: truncate(a.out.movement.description, GLOSA_MAX),
      detail: a.reason,
    };
  }
  if (a.kind === "convert:transfer") {
    const m = a.item.movement;
    const [outName, inName] =
      m.direction === "in"
        ? [a.existing.accountName, a.item.account.accountName]
        : [a.item.account.accountName, a.existing.accountName];
    return {
      action: a.kind,
      date: formatIsoDmy(m.date),
      account: `${outName} → ${inName}`,
      amount: signed(m.direction, a.item.amountMinor, a.item.account.currency),
      glosa: truncate(m.description, GLOSA_MAX),
      detail: a.reason,
    };
  }
  return {
    action: a.kind,
    date: formatIsoDmy(a.item.movement.date),
    account: a.item.account.accountName,
    amount: signed(a.item.movement.direction, a.item.amountMinor, a.item.account.currency),
    glosa: truncate(a.item.movement.description, GLOSA_MAX),
    detail: a.reason,
  };
}

export function renderPlanTable(plan: SyncPlan): string {
  if (plan.actions.length === 0) return "No hay movimientos en el rango pedido.";
  const header: Row = {
    action: "Acción",
    date: "Fecha",
    account: "Cuenta",
    amount: "Monto",
    glosa: "Glosa",
    detail: "Detalle",
  };
  const rows = [header, ...plan.actions.map((a) => rowOf(a))];
  const widths = {
    action: Math.max(...rows.map((r) => r.action.length)),
    date: Math.max(...rows.map((r) => r.date.length)),
    account: Math.max(...rows.map((r) => r.account.length)),
    amount: Math.max(...rows.map((r) => r.amount.length)),
    glosa: Math.max(...rows.map((r) => r.glosa.length)),
  };
  const line = (r: Row) =>
    [
      r.action.padEnd(widths.action),
      r.date.padEnd(widths.date),
      r.account.padEnd(widths.account),
      r.amount.padStart(widths.amount),
      r.glosa.padEnd(widths.glosa),
      r.detail,
    ].join("  ");
  const sep = "-".repeat(
    widths.action + widths.date + widths.account + widths.amount + widths.glosa + 10 + 7,
  );
  return [line(header), sep, ...rows.slice(1).map(line)].join("\n");
}

export function renderSummary(counts: SyncCounts, committed: boolean): string {
  const skipped = `omitidos: ${counts.skipExisting} existentes, ${counts.skipPending} pendientes, ${counts.skipInstallment} cuotas`;
  const adopted =
    counts.adopted > 0
      ? ` · ${counts.adopted} adoptados (ya guardados por otro proveedor; no se escribe)`
      : "";
  if (committed) {
    return `Escrito: ${counts.create} creados · ${counts.link} enlazados · ${counts.transfer} transferencias · ${counts.convert} convertidos en transferencia · ${skipped} · ${counts.review} en revisión${adopted}`;
  }
  return `Plan: ${counts.create} por crear · ${counts.link} por enlazar · ${counts.transfer} transferencias · ${counts.convert} por convertir en transferencia · ${skipped} · ${counts.review} en revisión${adopted}`;
}

/** "" si no hay. Ej.: "Omitidos por existir desde Santander España (archivo): 12 (10 por glosa; 2 por monto y fecha con glosa distinta)." */
export function renderSiblingSkips(plan: SyncPlan): string {
  const bySource = new Map<string, { glosa: number; monto: number }>();
  for (const a of plan.actions) {
    if (a.kind !== "skip:existing" || !a.sibling) continue;
    const c = bySource.get(a.sibling.source) ?? { glosa: 0, monto: 0 };
    c[a.sibling.by] += 1;
    bySource.set(a.sibling.source, c);
  }
  return [...bySource.entries()]
    .map(([source, c]) => {
      const parts = [
        ...(c.glosa > 0 ? [`${c.glosa} por glosa`] : []),
        ...(c.monto > 0 ? [`${c.monto} por monto y fecha con glosa distinta`] : []),
      ];
      return `Omitidos por existir desde ${sourceLabel(source) ?? source}: ${c.glosa + c.monto} (${parts.join("; ")}).`;
    })
    .join("\n");
}

/** "" si no hay. Movimientos que el proveedor ya guardó en otra cuenta (#24): no se escribió nada. */
export function renderElsewhereSkips(plan: SyncPlan): string {
  const lines: string[] = [];
  for (const a of plan.actions) {
    if (a.kind !== "skip:existing" || !a.elsewhere) continue;
    const r = rowOf(a);
    lines.push(`  - ${r.date} · ${r.account} · ${r.amount} · ${r.glosa}: está en «${a.elsewhere.accountName}»`);
  }
  if (lines.length === 0) return "";
  return [
    "Ya guardados en otra cuenta (no se escribió nada; corrígelos en la app y vuelve a correr):",
    ...lines,
  ].join("\n");
}

export function renderReviews(plan: SyncPlan): string {
  const reviews = plan.actions.filter((a) => a.kind === "review");
  if (reviews.length === 0) return "";
  const lines = reviews.map((a) => {
    const r = rowOf(a);
    return `  - ${r.date} · ${r.account} · ${r.amount} · ${r.glosa}: ${r.detail}`;
  });
  return ["En revisión (no se escribió nada):", ...lines].join("\n");
}

export function renderProviderNotes(
  label: string,
  notes: readonly ProviderNote[],
): string {
  if (notes.length === 0) return "";
  const lines = notes.map(
    (n) => `  - ${n.date ? formatIsoDmy(n.date) : "sin fecha"} · ${n.summary}: ${n.reason}`,
  );
  return [
    `${label}: actividades que no se importaron automáticamente (no se escribió nada por ellas):`,
    ...lines,
  ].join("\n");
}

export function renderUnlinked(
  rows: { external: ExternalAccount; reason: string; suggestion: string | null }[],
): string {
  if (rows.length === 0) return "";
  const lines = rows.map((r) => {
    const base = `  - «${r.external.name}» (${r.external.kind}, ${r.external.currency}, ref ${r.external.ref}): ${r.reason}.`;
    const tail = r.suggestion
      ? ` Sugerida: «${r.suggestion}». Corre con --link para enlazarla.`
      : " No hay una cuenta compatible (mismo tipo y moneda): corre con --link para elegir una o crear una nueva.";
    return base + tail;
  });
  return ["Cuentas del banco sin enlace (no se sincronizaron):", ...lines].join("\n");
}

/** Aviso con el conteo de movimientos que quedan (o quedaron) en «Por categorizar». "" si es 0. */
export function renderUncategorizedHint(
  count: number,
  opts: { hasRules: boolean; committed: boolean },
): string {
  if (count === 0) return "";
  const subject = count === 1 ? "1 movimiento" : `${count} movimientos`;
  const verb = opts.committed
    ? count === 1
      ? "quedó"
      : "quedaron"
    : count === 1
      ? "quedaría"
      : "quedarían";
  const head = `${subject} ${verb} en «${UNCATEGORIZED_CATEGORY_NAME}».`;
  return opts.hasRules
    ? `${head} Agrega reglas en scripts/bank-sync/rules.json o categorízalos en /movimientos.`
    : `${head} Para categorizarlos solos, copia scripts/bank-sync/rules.example.json a scripts/bank-sync/rules.json y ajústalo.`;
}
