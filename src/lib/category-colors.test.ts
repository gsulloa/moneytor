import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CATEGORY_COLORS, CATEGORY_OTHER_COLOR } from "./categories.ts";

function channel(hex: string, i: number): number {
  const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function luminance(hex: string): number {
  return 0.2126 * channel(hex, 0) + 0.7152 * channel(hex, 1) + 0.0722 * channel(hex, 2);
}
/** Ratio de contraste WCAG entre dos colores "#rrggbb". */
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const entries: { key: string; light: string; dark: string }[] = [
  ...Object.entries(CATEGORY_COLORS).map(([key, v]) => ({ key, light: v.light, dark: v.dark })),
  { key: "other", ...CATEGORY_OTHER_COLOR },
];

test("colores de categoría: contraste >= 3:1 en claro (tarjeta y fondo)", () => {
  for (const { key, light } of entries) {
    assert.ok(contrast(light, "#FFFFFF") >= 3, `${key} light vs #FFFFFF`);
    assert.ok(contrast(light, "#F8FAFC") >= 3, `${key} light vs #F8FAFC`);
  }
});

test("colores de categoría: contraste >= 3:1 en oscuro (tarjeta y fondo)", () => {
  for (const { key, dark } of entries) {
    assert.ok(contrast(dark, "#192134") >= 3, `${key} dark vs #192134`);
    assert.ok(contrast(dark, "#0F172A") >= 3, `${key} dark vs #0F172A`);
  }
});

test("globals.css coincide con CATEGORY_COLORS", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const block = (start: string) => {
    const a = css.indexOf(start);
    assert.ok(a >= 0, start);
    return css.slice(a, css.indexOf("}", a));
  };
  const light = block(":root {");
  const dark = block(".dark {");
  for (const { key, light: l, dark: d } of entries) {
    assert.ok(light.includes(`--cat-${key}: ${l};`), `--cat-${key} claro`);
    assert.ok(dark.includes(`--cat-${key}: ${d};`), `--cat-${key} oscuro`);
  }
});
