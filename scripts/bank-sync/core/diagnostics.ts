// Diagnóstico de fallos previos al login (siempre activo). El texto visible se guarda tal cual
// (herramienta personal); HTML solo acotado y saneado de secciones sin formularios (opt-in por
// diagnóstico, #141); nunca URL con query, cookies, storage, headers ni tokens, y los
// secretos registrados se ocultan; volcado ARIA opcional (`aria.yml` y `aria-<clave>.yml`, truncados y con scrubber). Carpeta 0700 y archivos 0600 en `.bank-sync/diagnostics/`.
import { existsSync, lstatSync, readdirSync, rmSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { addDays } from "../../../src/lib/periods.ts";
import { isValidIsoDate } from "../../../src/lib/transactions.ts";
import { stamp } from "./capture.ts";
import type { Logger, ProviderId } from "./provider.ts";
import type { SecretScrubber } from "./secrets.ts";

export const MAX_DIAG_TEXT = 20_000;
export const MAX_DIAG_HTML = 50_000;
export const MAX_DIAG_ARIA = 100_000;

export type DiagnosticMeta = Record<string, string | number | boolean | null | readonly string[]>;
export type DiagnosticInput = {
  name: string;
  meta: DiagnosticMeta;
  /** innerText visible; se trunca. */
  text: string;
  /** HTML acotado de una sección SIN formularios de login (p. ej. la tabla de la CMR, #141); se sanea con
   *  `sanitizeDiagHtml` y pasa por el scrubber. */
  html?: string;
  /** Volcado ARIA (`ariaSnapshot`) de la página; se trunca y pasa por el scrubber; nunca storage/cookies/headers. */
  aria?: string;
  /** Volcados ARIA adicionales: cada clave (`/^[a-z0-9-]{1,20}$/`) con valor no vacío se escribe como
   *  `aria-<clave>.yml`, con el mismo tratamiento que `aria`. Claves inválidas se ignoran. */
  extraAria?: Record<string, string>;
  /** PNG; solo si el llamador garantiza que no hay datos tipeados. */
  screenshot?: Uint8Array | null;
};
export type Diagnostics = {
  /** Devuelve la ruta para mostrar o null si no se pudo guardar. Nunca lanza. */
  save(input: DiagnosticInput): Promise<string | null>;
};

export function createDiagnostics(opts: {
  root: string;
  providerId: ProviderId;
  scrubber: SecretScrubber;
  log: Logger;
  now?: () => Date;
}): Diagnostics {
  const now = opts.now ?? (() => new Date());
  return {
    async save(input) {
      try {
        const safeName =
          input.name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") ||
          "diagnostico";
        const when = now();
        const folder = `${opts.providerId}-${stamp(when)}-${safeName}`;
        const dir = join(opts.root, ".bank-sync", "diagnostics", folder);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await chmod(dir, 0o700);
        const write = async (file: string, body: string | Uint8Array) => {
          const path = join(dir, file);
          await writeFile(path, body, { mode: 0o600 });
          await chmod(path, 0o600);
        };
        const truncated = input.text.length > MAX_DIAG_TEXT;
        const html =
          typeof input.html === "string" && input.html !== ""
            ? sanitizeDiagHtml(input.html, MAX_DIAG_HTML)
            : null;
        const htmlMeta =
          html !== null ? { htmlTruncated: html.length > MAX_DIAG_HTML } : {};
        const hasAria = typeof input.aria === "string" && input.aria !== "";
        const ariaMeta = hasAria ? { ariaTruncated: (input.aria as string).length > MAX_DIAG_ARIA } : {};
        const extra = input.extraAria ?? {};
        const ariaKeys = Object.keys(extra).filter(
          (k) => /^[a-z0-9-]{1,20}$/.test(k) && typeof extra[k] === "string" && extra[k] !== "",
        );
        const ariaExtraMeta = ariaKeys.length > 0 ? { ariaExtra: ariaKeys } : {};
        const writeAria = async (file: string, raw: string) => {
          const aria = stripAriaUrlQueries(raw);
          await write(
            file,
            opts.scrubber.text(aria.slice(0, MAX_DIAG_ARIA)) +
              (aria.length > MAX_DIAG_ARIA ? `\n# … truncado a ${MAX_DIAG_ARIA} caracteres` : ""),
          );
        };
        await write(
          "meta.json",
          JSON.stringify(
            opts.scrubber.json({
              ...input.meta,
              savedAt: when.toISOString(),
              textTruncated: truncated,
              ...htmlMeta,
              ...ariaMeta,
              ...ariaExtraMeta,
            }),
            null,
            2,
          ),
        );
        await write(
          "page.txt",
          opts.scrubber.text(input.text.slice(0, MAX_DIAG_TEXT)) +
            (truncated ? `\n[… texto truncado a ${MAX_DIAG_TEXT} caracteres]` : ""),
        );
        if (html !== null) await write("section.html", opts.scrubber.text(html));
        if (hasAria) await writeAria("aria.yml", input.aria as string);
        for (const key of ariaKeys) await writeAria(`aria-${key}.yml`, extra[key] as string);
        if (input.screenshot && input.screenshot.length > 0) {
          await write("screenshot.png", input.screenshot);
        }
        const display = `.bank-sync/diagnostics/${folder}`;
        opts.log.info(`Diagnóstico guardado en ${display}`);
        return display;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        opts.log.warn(`No se pudo guardar el diagnóstico: ${msg}`);
        return null;
      }
    },
  };
}

/** Saneo del HTML de un diagnóstico: sin estilos, scripts, comentarios, atributos de Angular ni valores de inputs. */
export function sanitizeDiagHtml(html: string, max: number): string {
  const clean = html
    .replace(/<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s_ng(content|host)-[\w-]+=""/g, "")
    .replace(/\svalue="[^"]*"/g, ' value="…"')
    .replace(/>\s+</g, "><");
  if (clean.length <= max) return clean;
  return clean.slice(0, max) + `\n<!-- … HTML truncado a ${max} caracteres -->`;
}

/** Recorta query y fragmento de las líneas `/url:` del snapshot ARIA (pueden traer tokens o ids de sesión). */
export function stripAriaUrlQueries(aria: string): string {
  return aria.replace(/^(\s*-?\s*\/url:\s*)(\S*?)[?#]\S*$/gm, "$1$2");
}

/** host + pathname sin query, hash ni ids de sesión. */
export function safeUrlPath(url: string): string {
  if (url === "about:blank") return "about:blank";
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "(desconocida)";
  }
  const segments = u.pathname.split("/").map((seg) => {
    const s = seg.split(";")[0] ?? "";
    if (s.length > 24 || (/^[A-Za-z0-9_-]{16,}$/.test(s) && /\d/.test(s))) return ":id";
    return s;
  });
  return u.host + segments.join("/");
}

export function describeAge(ms: number): string {
  if (ms < 0) return "0 min";
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(ms / 3_600_000);
  if (h < 48) return `${h} h`;
  return `${Math.floor(ms / 86_400_000)} d`;
}

// Nombre de carpeta: `<proveedor>-AAAAMMDD-HHMMSS[-<caso>]` (ver `createDiagnostics`).
export const DIAG_DIR_DATE_RE = /-(\d{4})(\d{2})(\d{2})-\d{6}(?:-|$)/;

/** Carpetas con fecha anterior a (today - (keepDays - 1)); mismo criterio que `logsToDelete`. */
export function diagnosticsToDelete(names: readonly string[], today: string, keepDays: number): string[] {
  const cutoff = addDays(today, -(keepDays - 1));
  return names.filter((n) => {
    const m = DIAG_DIR_DATE_RE.exec(n);
    if (m === null) return false;
    const iso = `${m[1]}-${m[2]}-${m[3]}`;
    return isValidIsoDate(iso) && iso < cutoff;
  });
}

/** Borra solo carpetas (no symlinks ni archivos) de diagnóstico vencidas. Nunca lanza. */
export function rotateDiagnostics(
  root: string,
  today: string,
  keepDays: number,
): { deleted: string[] } {
  const dir = join(root, ".bank-sync", "diagnostics");
  const deleted: string[] = [];
  if (!existsSync(dir)) return { deleted };
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return { deleted };
  }
  for (const n of diagnosticsToDelete(names, today, keepDays)) {
    try {
      const path = join(dir, n);
      const st = lstatSync(path);
      if (!st.isDirectory() || st.isSymbolicLink()) continue;
      rmSync(path, { recursive: true, force: true });
      deleted.push(n);
    } catch {
      // se reintenta en la próxima corrida
    }
  }
  return { deleted };
}
