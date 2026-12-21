// Decisión pura sobre el aviso publicitario de Santander: ¿es un aviso? y ¿cuál es su X? El DOM lo describe `ui.ts`.
import { SAN_PROMO } from "./config.ts";
import { isForbiddenClick } from "./parse.ts";

/** px del viewport del frame. */
export type PromoBox = { x: number; y: number; w: number; h: number };
export type PromoCandidate = {
  /** Índice marcado como data-bs-promo-c="<i>". */
  i: number;
  tag: string;
  role: string;
  /** aria-label || title || alt. */
  name: string;
  text: string;
  /** `${class} ${id} ${data-testid}` en minúsculas. */
  attrs: string;
  /** <a href> a otra página (no "#", ni "javascript:", ni vacío). */
  navLink: boolean;
  box: PromoBox;
};
export type PromoDom = {
  frame: "main" | "child";
  viewport: { w: number; h: number };
  root: {
    label: string;
    role: string;
    text: string;
    /** `skipText` evaluado sobre el texto completo (antes de truncar). */
    skip?: boolean;
    box: PromoBox;
    fixed: boolean;
    ariaModal: boolean;
    hasNav: boolean;
    /** El root o un ancestro tiene `aria-hidden="true"`: oculto para accesibilidad, no es un aviso vivo. */
    ariaHidden?: boolean;
  };
  candidates: PromoCandidate[];
};
export type PromoCloseHow = "name" | "attr" | "corner";

export function isPromoOverlay(dom: PromoDom): boolean {
  const { root } = dom;
  const g = SAN_PROMO.geometry;
  if (root.hasNav || root.ariaHidden) return false;
  if (SAN_PROMO.menuLabel.test(root.label)) return false;
  if (root.skip || SAN_PROMO.skipText.test(root.text)) return false;
  if (root.box.w < g.minRootW || root.box.h < g.minRootH) return false;
  const modalLike =
    dom.frame === "child" ||
    root.fixed ||
    root.ariaModal ||
    root.role === "dialog" ||
    root.role === "alertdialog";
  if (!modalLike) return false;
  return dom.candidates.length > 0;
}

export function choosePromoClose(dom: PromoDom): { i: number; how: PromoCloseHow } | null {
  const ok = dom.candidates.filter(
    (c) => c.box.w > 0 && c.box.h > 0 && !isForbiddenClick(`${c.name} ${c.text}`.trim()),
  );
  const byName = ok.find((c) => SAN_PROMO.closeName.test(c.name) || SAN_PROMO.closeName.test(c.text));
  if (byName) return { i: byName.i, how: "name" };
  const byAttr = ok.find(
    (c) =>
      SAN_PROMO.closeAttr.test(c.attrs) &&
      !/sesi|logout|session/i.test(c.attrs) &&
      (c.text === "" || SAN_PROMO.closeName.test(c.text)),
  );
  if (byAttr) return { i: byAttr.i, how: "attr" };
  const max = SAN_PROMO.geometry.maxCloseSide;
  const { root, viewport } = dom;
  let best: { i: number; score: number } | null = null;
  for (const c of ok) {
    if (c.text !== "" || c.name !== "" || c.navLink) continue;
    if (c.box.w > max || c.box.h > max) continue;
    const cx = c.box.x + c.box.w / 2;
    const cy = c.box.y + c.box.h / 2;
    if (!(cx > viewport.w / 2 && cy < viewport.h / 2)) continue;
    if (
      cx < root.box.x ||
      cx > root.box.x + root.box.w ||
      cy < root.box.y ||
      cy > root.box.y + root.box.h
    ) {
      continue;
    }
    const score = cx - cy;
    if (best === null || score > best.score) best = { i: c.i, score };
  }
  return best ? { i: best.i, how: "corner" } : null;
}
