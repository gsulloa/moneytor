// Notificaciones de macOS vía osascript. El guion se escapa; nunca lanza.
import { BIN } from "./constants.ts";
import type { Cmd } from "./plist.ts";
import type { SystemRunner } from "./system.ts";

export type Notification = { title: string; message: string; sound: boolean };

export function appleScriptString(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ")}"`;
}

export function notificationScript(n: Notification): string {
  return (
    `display notification ${appleScriptString(n.message)} with title ${appleScriptString(n.title)}` +
    (n.sound ? ` sound name "Glass"` : "")
  );
}

export function osascriptCmd(n: Notification): Cmd {
  return { cmd: BIN.osascript, args: ["-e", notificationScript(n)] };
}

export function createNotifier(
  runner: SystemRunner,
  onError: (msg: string) => void,
): (n: Notification) => Promise<void> {
  return async (n) => {
    try {
      const r = await runner.run(osascriptCmd(n));
      if (r.code !== 0) onError(`No se pudo enviar la notificación (osascript salió con ${r.code}).`);
    } catch (e) {
      onError(`No se pudo enviar la notificación: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
}

export function createPrintingNotifier(
  out: (line: string) => void,
): (n: Notification) => Promise<void> {
  return async (n) => {
    out(`[notificación] ${n.title}: ${n.message}`);
  };
}
