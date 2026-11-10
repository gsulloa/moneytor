// Espera a que una lectura repetida deje de cambiar (p. ej. la lista de productos de un home que carga por partes).
export type StableOptions<T> = {
  read: () => Promise<T | null>; // null = aún no hay lectura válida
  key: (v: T) => string; // igualdad de lecturas
  stableMs: number;
  timeoutMs: number;
  everyMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
};

/** Devuelve la última lectura una vez estable `stableMs`, o la última válida al agotar `timeoutMs` (null si nunca hubo). */
export async function readUntilStable<T>(
  o: StableOptions<T>,
): Promise<{ value: T | null; stable: boolean }> {
  const end = o.now() + o.timeoutMs;
  let last: T | null = null;
  let lastKey: string | null = null;
  let since = 0;
  for (;;) {
    let v: T | null = null;
    try {
      v = await o.read();
    } catch {
      // la página puede estar navegando; se sigue intentando hasta el timeout
    }
    const t = o.now();
    if (v !== null) {
      const k = o.key(v);
      if (k !== lastKey) {
        lastKey = k;
        since = t;
      }
      last = v;
      if (t - since >= o.stableMs) return { value: last, stable: true };
    }
    if (t >= end) return { value: last, stable: false };
    await o.sleep(o.everyMs);
  }
}
