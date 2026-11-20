import assert from "node:assert/strict";
import { test } from "node:test";
import type { LinkCandidate, ReceiptLinkDecision } from "../../../src/lib/receipt-formats/index.ts";
import type { PlanRow } from "./plan.ts";
import type { UnlinkedReceipt } from "./repo.ts";
import {
  formatReceiptMoney,
  renderRelinkTable,
  renderReviewDetails,
  renderSummary,
  renderTable,
} from "./render.ts";

const base = { storeCode: "4567", totalMinor: 1234, currency: "EUR", lines: 3, detail: "" };
const tx: LinkCandidate = {
  id: "T1",
  occurredAt: "2026-01-05",
  amountMinor: 1234,
  note: null,
  type: "expense",
  accountId: "A",
  accountName: "Santander",
  accountType: "bank",
  currency: "EUR",
  linked: false,
};
const nbsp = (s: string) => s.replaceAll("\u00a0", " ");

test("formatReceiptMoney", () => {
  assert.equal(nbsp(formatReceiptMoney(1234, "EUR")), "12,34 €");
  assert.equal(nbsp(formatReceiptMoney(123456, "EUR")), "1.234,56 €");
});

test("renderReviewDetails imprime el motivo completo y null sin review", () => {
  const review: PlanRow = {
    action: "review",
    externalId: null,
    date: "2026-01-08",
    storeCode: null,
    totalMinor: null,
    currency: null,
    lines: null,
    detail: `Fila 3 de productos: importe inválido («${"y".repeat(100)}»).`,
  };
  const out = renderReviewDetails([
    { ...base, action: "create", externalId: "A", date: "2026-01-05" },
    review,
  ]);
  assert.ok(out?.startsWith("Detalle de tickets en revisión:\n- 08-01-2026: Fila 3"));
  assert.ok(out?.includes("y".repeat(100)));
  assert.equal(
    renderReviewDetails([{ ...base, action: "create", externalId: "A", date: "2026-01-05" }]),
    null,
  );
});

test("renderTable con una fila de cada acción y columna Enlace", () => {
  const rows: PlanRow[] = [
    { ...base, action: "create", externalId: "A", date: "2026-01-05" },
    { ...base, action: "create", externalId: "B", date: "2026-01-05" },
    { ...base, action: "create", externalId: "C", date: "2026-01-05" },
    { ...base, action: "create", externalId: "D", date: "2026-01-05" },
    { ...base, action: "create", externalId: "E", date: "2026-01-05" },
    { ...base, action: "create", externalId: "G", date: "2026-01-05" },
    { ...base, action: "skip:existing", externalId: "F", date: "2026-01-06" },
    { ...base, action: "skip:duplicado", externalId: "A", date: "2026-01-07" },
    {
      action: "review",
      externalId: null,
      date: "2026-01-08",
      storeCode: null,
      totalMinor: null,
      currency: null,
      lines: null,
      detail: "x".repeat(200),
    },
  ];
  const links = new Map<string, ReceiptLinkDecision>([
    ["A", { kind: "link", tx, fxRateMicro: null }],
    [
      "G",
      {
        kind: "link",
        tx: { ...tx, currency: "CLP", accountName: "Visa", amountMinor: 47141 },
        fxRateMicro: 1120004752,
      },
    ],
    ["B", { kind: "pending" }],
    ["C", { kind: "review", candidates: 2, shared: false }],
    ["D", { kind: "review", candidates: 1, shared: true }],
    ["E", { kind: "cash" }],
  ]);
  const t = nbsp(renderTable(rows, links));
  assert.ok(t.includes("12,34 €"));
  assert.ok(!t.includes("EUR 12,34"));
  assert.ok(t.includes("Enlace"));
  assert.ok(t.includes("link → Santander 05-01-2026"));
  assert.ok(t.includes("link → Visa 05-01-2026 · 1 € = 1.120 CLP"));
  assert.ok(t.includes("pendiente"));
  assert.ok(t.includes("review: 2 candidatos"));
  assert.ok(t.includes("review: candidato compartido"));
  assert.ok(t.includes("efectivo"));
  assert.ok(t.includes("skip:existing"));
  assert.ok(t.includes("skip:duplicado"));
  assert.ok(t.includes("review: xxx"));
  assert.ok(t.includes("…"));
  assert.ok(t.split("\n").at(-1)?.includes("—"));
  assert.ok(!t.includes("x".repeat(100)));
});

test("renderRelinkTable", () => {
  assert.equal(renderRelinkTable([], new Map()), null);
  const item: UnlinkedReceipt = {
    receiptId: "r1",
    externalId: "X",
    storeCode: "4567",
    purchasedOn: "2026-01-03",
    totalMinor: 1234,
    currency: "EUR",
    paymentMethod: "card",
  };
  const t = nbsp(renderRelinkTable([item], new Map([["X", { kind: "pending" }]])) ?? "");
  assert.ok(t.startsWith("Tickets anteriores sin enlace:"));
  assert.ok(t.includes("03-01-2026"));
  assert.ok(t.includes("12,34 €"));
  assert.ok(t.includes("pendiente"));
});

test("renderTable vacío y resumen", () => {
  assert.equal(renderTable([], new Map()), "No se encontraron tickets en el rango.");
  const p = {
    counts: { create: 1, existing: 2, duplicate: 3, review: 4 },
    messages: 9,
    skipped: 1,
    since: "2026-01-01",
    until: "2026-01-31",
    links: { link: 1, pending: 2, review: 3, cash: 4 },
  };
  const dry = renderSummary({ ...p, committed: null });
  assert.ok(dry.includes("01-01-2026 a 31-01-2026"));
  assert.ok(dry.includes("Enlaces: 1 enlazados, 2 pendientes, 3 en revisión, 4 en efectivo."));
  assert.ok(dry.includes("Dry-run: no se escribió nada."));
  assert.ok(
    renderSummary({ ...p, committed: { importId: null, created: 0, linked: 0 } }).includes(
      "Sin cambios: no había nada que escribir.",
    ),
  );
  assert.ok(
    renderSummary({ ...p, committed: { importId: "i", created: 2, linked: 1 } }).includes(
      "Guardado: 2 tickets creados y 1 enlazados.",
    ),
  );
});
