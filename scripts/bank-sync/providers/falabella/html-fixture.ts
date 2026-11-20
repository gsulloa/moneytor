// Helper SOLO para tests: extrae por regex las fixtures HTML a las mismas formas crudas que
// devuelve `site.ts` (no hay parser HTML en las dependencias).
import { readFileSync } from "node:fs";
import type { CmrPagerState } from "./cmr-pager.ts";
import type { CcRowRaw, CmrTableRaw } from "./parse.ts";

export function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Imita `textContent` (sin trim). */
export function innerText(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ""));
}

export function extractLinkTexts(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)) {
    const aria = /aria-label="([^"]*)"/.exec(m[1]);
    const text = (aria ? decodeEntities(aria[1]) : innerText(m[2])).replace(/\s+/g, " ").trim();
    if (text) out.push(text);
  }
  return out;
}

export function extractCcRows(html: string): CcRowRaw[] {
  const table = /<table[^>]*id="ctbListMovbfch"[^>]*>([\s\S]*?)<\/table>/.exec(html);
  if (!table) return [];
  const trs = Array.from(table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)).slice(1);
  return trs.map((tr) =>
    Array.from(tr[1].matchAll(/<(td|th)([^>]*)>([\s\S]*?)<\/\1>/g)).map((c) => ({
      text: innerText(c[3]),
      sortvalue: /sortvalue="([^"]*)"/.exec(c[2])?.[1] ?? null,
    })),
  );
}

export function extractCmrTables(html: string): CmrTableRaw[] {
  const out: CmrTableRaw[] = [];
  for (const t of html.matchAll(/<table([^>]*)>([\s\S]*?)<\/table>/g)) {
    if (/\bhidden\b/.test(t[1])) continue;
    const thead = /<thead>([\s\S]*?)<\/thead>/.exec(t[2])?.[1] ?? "";
    const tbody = /<tbody>([\s\S]*?)<\/tbody>/.exec(t[2])?.[1] ?? "";
    const headers = Array.from(thead.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)).map((h) =>
      innerText(h[1]).trim(),
    );
    const rows = Array.from(tbody.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)).map((tr) =>
      Array.from(tr[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)).map((c) => innerText(c[1])),
    );
    out.push({ headers, rows });
  }
  return out;
}

/** Páginas de la fixture paginada: cada <app-movements-table> es una página con su paginador (#137). */
export function extractCmrPagerPages(html: string): { tables: CmrTableRaw[]; state: CmrPagerState }[] {
  const enabled = (block: string, alt: string): boolean => {
    for (const b of block.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
      if (b[2].includes(`alt="${alt}"`)) return !/\bdisabled\b/.test(b[1]);
    }
    return false;
  };
  return Array.from(html.matchAll(/<app-movements-table\b[^>]*>([\s\S]*?)<\/app-movements-table>/g)).map(
    (m) => ({
      tables: extractCmrTables(m[1]),
      state: {
        found: true,
        count: 1,
        page: innerText(/<span class="m-2">([\s\S]*?)<\/span>/.exec(m[1])?.[1] ?? "").trim(),
        nextEnabled: enabled(m[1], "boton avanzar"),
        prevEnabled: enabled(m[1], "boton atras"),
      },
    }),
  );
}

export function readFixture(name: string): string {
  return readFileSync(`scripts/bank-sync/providers/falabella/fixtures/${name}`, "utf8");
}
