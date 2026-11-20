// Cierra los popups de marketing/encuestas que tapan los clics después del login.
// La lógica de decisión (`dismissOverlaysWith`) es pura sobre `OverlayPage`; el adaptador
// Playwright (`createOverlayPage`) se prueba a mano con `overlay.playwright.ts`.
import type { Locator, Page } from "playwright";
import { z } from "zod";
import type { DiagnosticMeta } from "../../core/diagnostics.ts";
import type { Logger } from "../../core/provider.ts";
import { OVERLAY_PROBE } from "./dom-scripts.ts";
import { assertSafeToClick } from "./parse.ts";
import { FALABELLA } from "./selectors.ts";

export interface OverlayPage {
  /** ¿Hay un overlay visible (backdrop o alguno de hostCss)? Nunca lanza (false ante error). */
  isOverlayVisible(): Promise<boolean>;
  /** Busca un botón de cierre dentro de los contenedores y lo clica. true si clicó. */
  clickCloseButton(): Promise<boolean>;
  /** Clic en una esquina del backdrop. true si clicó. */
  clickBackdrop(): Promise<boolean>;
  pressEscape(): Promise<void>;
  wait(ms: number): Promise<void>;
}
export type OverlayStep = "close" | "backdrop" | "escape";
export type DismissResult = {
  status: "none" | "dismissed" | "still_visible";
  steps: OverlayStep[];
};

export async function dismissOverlaysWith(
  page: OverlayPage,
  opts: { log: Logger; stepMs?: number; timeoutMs?: number; pollMs?: number },
): Promise<DismissResult> {
  const stepMs = opts.stepMs ?? FALABELLA.overlay.stepMs;
  const timeoutMs = opts.timeoutMs ?? FALABELLA.overlay.timeoutMs;
  const pollMs = opts.pollMs ?? FALABELLA.overlay.pollMs;
  const steps: OverlayStep[] = [];

  const visible = async (): Promise<boolean> => {
    try {
      return await page.isOverlayVisible();
    } catch {
      return false;
    }
  };
  // El tiempo se mide sumando lo esperado, no con el reloj real.
  const waitHidden = async (ms: number): Promise<boolean> => {
    let waited = 0;
    while (waited < ms) {
      if (!(await visible())) return true;
      try {
        await page.wait(pollMs);
      } catch {
        // seguir
      }
      waited += pollMs;
    }
    return !(await visible());
  };
  const attempt = async (fn: () => Promise<boolean>): Promise<boolean> => {
    try {
      return await fn();
    } catch {
      return false;
    }
  };

  if (!(await visible())) return { status: "none", steps };

  if (await attempt(() => page.clickCloseButton())) {
    steps.push("close");
    if (await waitHidden(stepMs)) return { status: "dismissed", steps };
  }
  if (await attempt(() => page.clickBackdrop())) {
    steps.push("backdrop");
    if (await waitHidden(stepMs)) return { status: "dismissed", steps };
  }
  try {
    await page.pressEscape();
  } catch {
    // seguir
  }
  steps.push("escape");
  if (await waitHidden(timeoutMs)) return { status: "dismissed", steps };

  opts.log.warn(
    "Banco Falabella: un aviso emergente sigue tapando la página después de intentar cerrarlo (botón cerrar, clic afuera y Escape). Se sigue igual; si algo falla, corre con --headful y ciérralo a mano.",
  );
  return { status: "still_visible", steps };
}

export type OverlayProbeEntry = {
  selector: string;
  isBackdrop: boolean;
  fixedCover: boolean;
  ariaModal: boolean;
};

/** Un contenedor solo bloquea si hay backdrop, un elemento fixed que cubre buena parte de la pantalla o aria-modal. */
export function isBlockingOverlay(entries: readonly OverlayProbeEntry[]): boolean {
  return entries.some((e) => e.isBackdrop || e.fixedCover || e.ariaModal);
}

const probeSchema = z.array(
  z.object({
    selector: z.string(),
    isBackdrop: z.boolean(),
    fixedCover: z.boolean(),
    ariaModal: z.boolean(),
  }),
);

export function createOverlayPage(
  page: Page,
  opts: { mode?: "blocking" | "any-visible" } = {},
): OverlayPage {
  const O = FALABELLA.overlay;
  const mode = opts.mode ?? "blocking";
  const visibleOf = (loc: Locator): Promise<boolean> => loc.isVisible().catch(() => false);

  return {
    async isOverlayVisible() {
      if (mode === "blocking") {
        try {
          const parsed = probeSchema.safeParse(await page.evaluate(OVERLAY_PROBE));
          return parsed.success && isBlockingOverlay(parsed.data);
        } catch {
          return false;
        }
      }
      if (await visibleOf(page.locator(O.backdropCss).first())) return true;
      for (const css of O.hostCss) {
        if (await visibleOf(page.locator(css).first())) return true;
      }
      return false;
    },

    async clickCloseButton() {
      for (const css of O.hostCss) {
        const container = page.locator(css).first();
        // No exigir visibilidad del contenedor: puede ser inline sin caja propia (hijos
        // `position:fixed`). Se exige solo al botón de cierre.
        const candidates = [
          container.getByRole("button", { name: O.closeName }),
          ...O.closeCss.map((c) => container.locator(c)),
        ];
        for (const candidate of candidates) {
          const button = candidate.first();
          if (!(await visibleOf(button))) continue;
          try {
            const text =
              (await button.getAttribute("aria-label")) ?? (await button.textContent()) ?? "";
            assertSafeToClick(text);
            await button.click({ timeout: O.clickTimeoutMs });
            return true;
          } catch {
            // candidato no clicable: probar el siguiente
          }
        }
      }
      return false;
    },

    async clickBackdrop() {
      const backdrop = page.locator(O.backdropCss).first();
      if (!(await visibleOf(backdrop))) return false;
      await backdrop.click({ position: { x: 5, y: 5 }, timeout: O.clickTimeoutMs });
      return true;
    },

    async pressEscape() {
      await page.keyboard.press("Escape");
    },

    async wait(ms) {
      await page.waitForTimeout(ms);
    },
  };
}

const overlaySummarySchema = z
  .object({
    selector: z.string(),
    tag: z.string(),
    id: z.string(),
    className: z.string(),
    role: z.string(),
    ariaLabel: z.string(),
    text: z.string(),
    buttons: z.array(z.string()),
    fixedCover: z.boolean().default(false),
    ariaModal: z.boolean().default(false),
    closeCandidates: z.array(z.string()).default([]),
  })
  .nullable();

/** Diagnóstico sanitizable del aviso que no se pudo cerrar: texto del aviso + estructura. Nunca lanza. */
export function overlayDiagnostic(
  raw: unknown,
  steps: readonly OverlayStep[],
): { text: string; meta: DiagnosticMeta } {
  const parsed = overlaySummarySchema.safeParse(raw);
  if (!parsed.success || parsed.data === null) {
    return { text: "", meta: { verdict: "overlay-still-visible", found: false, steps: [...steps] } };
  }
  const s = parsed.data;
  return {
    text: s.text,
    meta: {
      verdict: "overlay-still-visible",
      found: true,
      steps: [...steps],
      selector: s.selector,
      tag: s.tag,
      id: s.id,
      className: s.className,
      role: s.role,
      ariaLabel: s.ariaLabel,
      buttons: s.buttons.slice(0, 10),
      fixedCover: s.fixedCover,
      ariaModal: s.ariaModal,
      closeCandidates: s.closeCandidates.slice(0, 10),
      textLength: s.text.length,
    },
  };
}
