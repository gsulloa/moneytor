import assert from "node:assert/strict";
import { test } from "node:test";
import { choosePromoClose, isPromoOverlay } from "./promo.ts";
import type { PromoCandidate, PromoDom } from "./promo.ts";

function cand(over: Partial<PromoCandidate> = {}): PromoCandidate {
  return {
    i: 0,
    tag: "span",
    role: "",
    name: "",
    text: "",
    attrs: "",
    navLink: false,
    box: { x: 700, y: 220, w: 24, h: 24 },
    ...over,
  };
}

function dom(over: Partial<PromoDom> = {}, root: Partial<PromoDom["root"]> = {}): PromoDom {
  return {
    frame: "main",
    viewport: { w: 1000, h: 800 },
    root: {
      label: "",
      role: "",
      text: "Seguro inventado",
      box: { x: 250, y: 200, w: 500, h: 400 },
      fixed: true,
      ariaModal: false,
      hasNav: false,
      ...root,
    },
    candidates: [cand()],
    ...over,
  };
}

test("isPromoOverlay: raíz fija es aviso", () => {
  assert.equal(isPromoOverlay(dom()), true);
});

test("isPromoOverlay: descarta navegación, panel Menú, SMS, raíz chica, sin fixed y sin candidatos", () => {
  assert.equal(isPromoOverlay(dom({}, { hasNav: true })), false);
  assert.equal(isPromoOverlay(dom({}, { label: "Menú" })), false);
  assert.equal(isPromoOverlay(dom({}, { text: "Introduce el código SMS" })), false);
  assert.equal(isPromoOverlay(dom({}, { box: { x: 0, y: 0, w: 200, h: 100 } })), false);
  assert.equal(isPromoOverlay(dom({}, { fixed: false })), false);
  assert.equal(isPromoOverlay(dom({ candidates: [] })), false);
});

test("isPromoOverlay: iframe sin fixed sí es aviso", () => {
  assert.equal(isPromoOverlay(dom({ frame: "child" }, { fixed: false })), true);
});

test("choosePromoClose: prefiere el nombre «Cerrar»", () => {
  const d = dom({
    candidates: [cand({ i: 1 }), cand({ i: 2, tag: "button", name: "Cerrar", box: { x: 10, y: 10, w: 20, h: 20 } })],
  });
  assert.deepEqual(choosePromoClose(d), { i: 2, how: "name" });
});

test("choosePromoClose: clase de cerrar sin texto", () => {
  const d = dom({ candidates: [cand({ i: 3, attrs: "icon-close" })] });
  assert.deepEqual(choosePromoClose(d), { i: 3, how: "attr" });
});

test("choosePromoClose: esquina superior derecha, el más arriba a la derecha", () => {
  const d = dom({
    candidates: [
      cand({ i: 1, box: { x: 600, y: 300, w: 24, h: 24 } }),
      cand({ i: 2, box: { x: 710, y: 210, w: 24, h: 24 } }),
    ],
  });
  assert.deepEqual(choosePromoClose(d), { i: 2, how: "corner" });
});

test("choosePromoClose: nunca la oferta aunque su clase diga close", () => {
  const d = dom({
    candidates: [cand({ i: 1, tag: "button", text: "Lo quiero", attrs: "btn close" })],
  });
  assert.equal(choosePromoClose(d), null);
});

test("choosePromoClose: ignora navLink, grandes y abajo a la derecha", () => {
  assert.equal(choosePromoClose(dom({ candidates: [cand({ navLink: true })] })), null);
  assert.equal(
    choosePromoClose(dom({ candidates: [cand({ box: { x: 600, y: 220, w: 120, h: 120 } })] })),
    null,
  );
  assert.equal(
    choosePromoClose(dom({ candidates: [cand({ box: { x: 700, y: 500, w: 24, h: 24 } })] })),
    null,
  );
});

test("choosePromoClose: descarta «Cerrar sesión»", () => {
  const d = dom({ candidates: [cand({ i: 1, tag: "button", name: "Cerrar sesión" })] });
  assert.equal(choosePromoClose(d), null);
});

test("isPromoOverlay: skipText se evalúa con el flag de la página aunque el texto truncado no lo contenga", () => {
  assert.equal(isPromoOverlay(dom({}, { text: "Seguro inventado", skip: true })), false);
});
