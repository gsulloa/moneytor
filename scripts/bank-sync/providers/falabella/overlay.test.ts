import assert from "node:assert/strict";
import { test } from "node:test";
import type { Logger } from "../../core/provider.ts";
import { dismissOverlaysWith, isBlockingOverlay, overlayDiagnostic } from "./overlay.ts";
import type { OverlayPage, OverlayStep } from "./overlay.ts";

type FakeState = {
  visible: boolean;
  hidesOn: OverlayStep | "never" | "self";
  hasClose: boolean;
  closeThrows?: boolean;
  calls: string[];
  waited: number;
};

function makeFake(init: Partial<FakeState>): { page: OverlayPage; state: FakeState } {
  const state: FakeState = {
    visible: true,
    hidesOn: "never",
    hasClose: false,
    calls: [],
    waited: 0,
    ...init,
  };
  const hideIf = (step: OverlayStep) => {
    if (state.hidesOn === step) state.visible = false;
  };
  const page: OverlayPage = {
    async isOverlayVisible() {
      return state.visible;
    },
    async clickCloseButton() {
      state.calls.push("close");
      if (state.closeThrows) throw new Error("boom");
      if (!state.hasClose) return false;
      hideIf("close");
      return true;
    },
    async clickBackdrop() {
      state.calls.push("backdrop");
      hideIf("backdrop");
      return true;
    },
    async pressEscape() {
      state.calls.push("escape");
      hideIf("escape");
    },
    async wait(ms) {
      state.waited += ms;
      if (state.hidesOn === "self") state.visible = false;
    },
  };
  return { page, state };
}

function makeLog(): { log: Logger; warns: string[] } {
  const warns: string[] = [];
  const noop = () => undefined;
  return { log: { info: noop, warn: (m) => warns.push(m), error: noop, debug: noop }, warns };
}

const OPTS = { stepMs: 1_500, timeoutMs: 5_000, pollMs: 250 };

test("sin overlay no hace nada ni espera", async () => {
  const { page, state } = makeFake({ visible: false });
  const { log } = makeLog();
  const r = await dismissOverlaysWith(page, { log, ...OPTS });
  assert.deepEqual(r, { status: "none", steps: [] });
  assert.deepEqual(state.calls, []);
  assert.equal(state.waited, 0);
});

test("cierra con el botón de cierre", async () => {
  const { page, state } = makeFake({ hasClose: true, hidesOn: "close" });
  const { log } = makeLog();
  const r = await dismissOverlaysWith(page, { log, ...OPTS });
  assert.equal(r.status, "dismissed");
  assert.deepEqual(r.steps, ["close"]);
  assert.ok(!state.calls.includes("backdrop"));
});

test("sin botón, cierra con clic en el backdrop", async () => {
  const { page } = makeFake({ hidesOn: "backdrop" });
  const { log } = makeLog();
  const r = await dismissOverlaysWith(page, { log, ...OPTS });
  assert.equal(r.status, "dismissed");
  assert.deepEqual(r.steps, ["backdrop"]);
});

test("solo Escape lo cierra", async () => {
  const { page } = makeFake({ hidesOn: "escape" });
  const { log } = makeLog();
  const r = await dismissOverlaysWith(page, { log, ...OPTS });
  assert.equal(r.status, "dismissed");
  assert.deepEqual(r.steps, ["backdrop", "escape"]);
});

test("si nunca se va avisa una vez y termina", async () => {
  const { page, state } = makeFake({ hidesOn: "never", hasClose: true });
  const { log, warns } = makeLog();
  const r = await dismissOverlaysWith(page, { log, ...OPTS });
  assert.equal(r.status, "still_visible");
  assert.equal(warns.length, 1);
  assert.match(warns[0], /--headful/);
  assert.ok(state.waited <= OPTS.stepMs * 2 + OPTS.timeoutMs + OPTS.pollMs, String(state.waited));
});

test("si clickCloseButton lanza se trata como no encontrado", async () => {
  const { page } = makeFake({ closeThrows: true, hidesOn: "backdrop" });
  const { log } = makeLog();
  const r = await dismissOverlaysWith(page, { log, ...OPTS });
  assert.equal(r.status, "dismissed");
  assert.deepEqual(r.steps, ["backdrop"]);
});

test("cierra con el botón sin tocar backdrop ni Escape (contenedor sin caja propia)", async () => {
  // El adaptador ya no exige visibilidad del contenedor; la decisión depende solo del botón.
  const { page, state } = makeFake({ hasClose: true, hidesOn: "close" });
  const { log } = makeLog();
  const r = await dismissOverlaysWith(page, { log, ...OPTS });
  assert.deepEqual(r, { status: "dismissed", steps: ["close"] });
  assert.deepEqual(state.calls, ["close"]);
});

test("si se va solo durante la espera queda dismissed", async () => {
  const { page } = makeFake({ hasClose: true, hidesOn: "self" });
  const { log } = makeLog();
  const r = await dismissOverlaysWith(page, { log, ...OPTS });
  assert.equal(r.status, "dismissed");
});

test("overlayDiagnostic: null and invalid shapes give found=false", () => {
  const a = overlayDiagnostic(null, ["close", "escape"]);
  assert.equal(a.meta.found, false);
  assert.deepEqual(a.meta.steps, ["close", "escape"]);
  assert.equal(a.text, "");
  assert.equal(overlayDiagnostic({ nope: 1 }, []).meta.found, false);
});

test("overlayDiagnostic: valid summary keeps text and structure", () => {
  const text = "Promo de ejemplo: 3x2 en lo que sea";
  const d = overlayDiagnostic(
    {
      selector: "app-marketing",
      tag: "app-marketing",
      id: "",
      className: "x",
      role: "",
      ariaLabel: "",
      text,
      buttons: Array.from({ length: 12 }, (_, i) => `b${i}`),
    },
    ["backdrop"],
  );
  assert.equal(d.text, text);
  assert.equal((d.meta.buttons as string[]).length, 10);
  assert.equal(d.meta.selector, "app-marketing");
  assert.equal(d.meta.tag, "app-marketing");
  assert.equal(d.meta.textLength, text.length);
  assert.equal(d.meta.found, true);
});

test("isBlockingOverlay: sección inline visible no bloquea; backdrop, fixed o aria-modal sí", () => {
  const base = { selector: "app-marketing", isBackdrop: false, fixedCover: false, ariaModal: false };
  assert.equal(isBlockingOverlay([]), false);
  assert.equal(isBlockingOverlay([base]), false);
  assert.equal(isBlockingOverlay([{ ...base, isBackdrop: true }]), true);
  assert.equal(isBlockingOverlay([base, { ...base, fixedCover: true }]), true);
  assert.equal(isBlockingOverlay([{ ...base, ariaModal: true }]), true);
});

test("overlayDiagnostic: campos nuevos en el meta y defaults si faltan", () => {
  const raw = {
    selector: "app-marketing",
    tag: "app-marketing",
    id: "",
    className: "",
    role: "",
    ariaLabel: "",
    text: "Sección de ejemplo",
    buttons: [],
  };
  const withNew = overlayDiagnostic(
    {
      ...raw,
      fixedCover: true,
      ariaModal: true,
      closeCandidates: Array.from({ length: 12 }, (_, i) => `div.close-${i}`),
    },
    [],
  );
  assert.equal(withNew.meta.fixedCover, true);
  assert.equal(withNew.meta.ariaModal, true);
  assert.equal((withNew.meta.closeCandidates as string[]).length, 10);
  const without = overlayDiagnostic(raw, []);
  assert.equal(without.meta.found, true);
  assert.equal(without.meta.fixedCover, false);
  assert.deepEqual(without.meta.closeCandidates, []);
});
