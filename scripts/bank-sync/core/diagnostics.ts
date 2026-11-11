// Diagnóstico de fallos previos al login (siempre activo). El texto visible se guarda tal cual
// (herramienta personal); nunca HTML, URL con query, cookies, storage, headers ni tokens, y los
// secretos registrados se ocultan. Carpeta 0700 y archivos 0600 en `.bank-sync/diagnostics/`.
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stamp } from "./capture.ts";
import type { Logger, ProviderId } from "./provider.ts";
import type { SecretScrubber } from "./secrets.ts";

export const MAX_DIAG_TEXT = 20_000;

export type DiagnosticMeta = Record<string, string | number | boolean | null | readonly string[]>;
export type DiagnosticInput = {
  name: string;
  meta: DiagnosticMeta;
  /** innerText visible; se trunca. */
  text: string;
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
        await write(
          "meta.json",
          JSON.stringify(
            opts.scrubber.json({
              ...input.meta,
              savedAt: when.toISOString(),
              textTruncated: truncated,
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
