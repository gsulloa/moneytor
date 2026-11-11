// Capturas de respuestas crudas del banco: sin secretos (scrubber) y con el scrub estructural de cada proveedor; 0600 en carpeta 0700. Contienen datos personales: no se commitean ni se comparten tal cual.
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Capture, Logger, ProviderId } from "./provider.ts";
import type { SecretScrubber } from "./secrets.ts";

export function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function createCapture(opts: {
  dir: string | null;
  providerId: ProviderId;
  scrubber: SecretScrubber;
  log: Logger;
  now?: Date;
}): Capture {
  if (opts.dir === null) return { enabled: false, save: async () => {} };
  const runDir = join(opts.dir, `${opts.providerId}-${stamp(opts.now ?? new Date())}`);
  let seq = 0;
  let ready = false;
  return {
    enabled: true,
    async save(name, data, format = "json") {
      if (!ready) {
        await mkdir(runDir, { recursive: true, mode: 0o700 });
        await chmod(runDir, 0o700);
        ready = true;
        opts.log.info(`Capturas en ${runDir}`);
      }
      seq++;
      const safeName = name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "captura";
      const ext = format === "json" ? "json" : format === "html" ? "html" : "txt";
      const path = join(runDir, `${String(seq).padStart(3, "0")}-${safeName}.${ext}`);
      const body =
        format === "json"
          ? JSON.stringify(opts.scrubber.json(data), null, 2)
          : opts.scrubber.text(String(data));
      await writeFile(path, body, { mode: 0o600 });
      await chmod(path, 0o600);
    },
  };
}
