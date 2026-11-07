// Genera los íconos PWA (PNG) dibujando un SVG con el Chromium de Playwright.
// Se corre a mano: pnpm pwa:icons (y se commitean los PNG).
import { mkdir } from "node:fs/promises";
import path from "node:path";

const BG = "#1E40AF";
const FG = "#FFFFFF";
// Glifo `wallet` de lucide (ISC).
const WALLET_PATHS = [
  "M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1",
  "M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4",
];

type Variant = "any" | "maskable" | "apple";

export function iconSvg(variant: Variant, size: number): string {
  const rect =
    variant === "any"
      ? `<rect width="512" height="512" rx="112" fill="${BG}"/>`
      : `<rect width="512" height="512" fill="${BG}"/>`;
  const box = variant === "maskable" ? 240 : 288;
  const pos = (512 - box) / 2;
  const paths = WALLET_PATHS.map((d) => `<path d="${d}"/>`).join("");
  const glyph =
    `<svg x="${pos}" y="${pos}" width="${box}" height="${box}" viewBox="0 0 24 24" fill="none" ` +
    `stroke="${FG}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512">${rect}${glyph}</svg>`;
}

const OUTPUTS = [
  { file: "public/icons/icon-192.png", variant: "any", size: 192 },
  { file: "public/icons/icon-512.png", variant: "any", size: 512 },
  { file: "public/icons/icon-maskable-512.png", variant: "maskable", size: 512 },
  { file: "src/app/apple-icon.png", variant: "apple", size: 180 },
] as const;

async function main() {
  const root = path.resolve(import.meta.dirname, "../..");
  const { chromium } = await import("playwright");
  let browser;
  try {
    browser = await chromium.launch();
  } catch {
    console.error("Falta Chromium para Playwright. Ejecuta: pnpm exec playwright install chromium");
    process.exit(1);
  }
  try {
    for (const { file, variant, size } of OUTPUTS) {
      const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
      await page.setContent(
        `<!doctype html><html><body style="margin:0;background:transparent">${iconSvg(variant, size)}</body></html>`,
      );
      const out = path.join(root, file);
      await mkdir(path.dirname(out), { recursive: true });
      await page.screenshot({ path: out, omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
      await page.close();
      console.log(`OK ${file} ${size}x${size}`);
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
