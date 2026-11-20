// Plist del LaunchAgent y comandos de launchctl. Puro: no ejecuta nada.
import { dirname } from "node:path";
import { BIN, LAUNCHD_LABEL, SCHEDULE_ENTRY, SYSTEM_PATH } from "./constants.ts";
import type { CalendarTime } from "./times.ts";

export type PlistInput = {
  label: string;
  nodePath: string;
  tsxCli: string;
  repoRoot: string;
  home: string;
  times: CalendarTime[];
  stdoutPath: string;
  stderrPath: string;
  /** Ruta absoluta de codex (propuestas de categoría, #94). */
  codexBin?: string | null;
  /** PLAYWRIGHT_BROWSERS_PATH estable (#126). */
  browsersPath: string;
};

export function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildPlist(input: PlistInput): string {
  const s = (v: string) => `<string>${xmlEscape(v)}</string>`;
  const intervals = input.times.flatMap((t) => [
    "    <dict>",
    "      <key>Hour</key>",
    `      <integer>${t.hour}</integer>`,
    "      <key>Minute</key>",
    `      <integer>${t.minute}</integer>`,
    "    </dict>",
  ]);
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  ${s(input.label)}`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    `    ${s(input.nodePath)}`,
    `    ${s(input.tsxCli)}`,
    `    ${s(SCHEDULE_ENTRY)}`,
    `    ${s("run")}`,
    "  </array>",
    "  <key>WorkingDirectory</key>",
    `  ${s(input.repoRoot)}`,
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    "    <key>HOME</key>",
    `    ${s(input.home)}`,
    "    <key>PATH</key>",
    `    ${s(`${dirname(input.nodePath)}:${SYSTEM_PATH}`)}`,
    "    <key>PLAYWRIGHT_BROWSERS_PATH</key>",
    `    ${s(input.browsersPath)}`,
    ...(input.codexBin ? ["    <key>MONEYTOR_CODEX_BIN</key>", `    ${s(input.codexBin)}`] : []),
    "  </dict>",
    "  <key>StartCalendarInterval</key>",
    "  <array>",
    ...intervals,
    "  </array>",
    "  <key>RunAtLoad</key>",
    "  <false/>",
    "  <key>StandardOutPath</key>",
    `  ${s(input.stdoutPath)}`,
    "  <key>StandardErrorPath</key>",
    `  ${s(input.stderrPath)}`,
    "</dict>",
    "</plist>",
  ];
  return `${lines.join("\n")}\n`;
}

export type Cmd = { cmd: string; args: string[] };

export function serviceTarget(uid: number): string {
  return `gui/${uid}/${LAUNCHD_LABEL}`;
}
export function bootoutCmd(uid: number): Cmd {
  return { cmd: BIN.launchctl, args: ["bootout", serviceTarget(uid)] };
}
export function enableCmd(uid: number): Cmd {
  return { cmd: BIN.launchctl, args: ["enable", serviceTarget(uid)] };
}
export function bootstrapCmd(uid: number, plistPath: string): Cmd {
  return { cmd: BIN.launchctl, args: ["bootstrap", `gui/${uid}`, plistPath] };
}
export function printCmd(uid: number): Cmd {
  return { cmd: BIN.launchctl, args: ["print", serviceTarget(uid)] };
}

/** Para dry-run: argumentos con espacios o vacíos van entre comillas simples. */
export function formatCmd(c: Cmd): string {
  const q = (a: string) => (a === "" || /[\s'"$`\\]/.test(a) ? `'${a.replace(/'/g, "'\\''")}'` : a);
  return [c.cmd, ...c.args.map(q)].join(" ");
}

export type LaunchctlInfo = { state: string | null; lastExitCode: string | null; runs: number | null };

export function parseLaunchctlPrint(stdout: string): LaunchctlInfo {
  const grab = (key: string): string | null => {
    const m = new RegExp(`^\\s*${key}\\s*=\\s*(.+?)\\s*$`, "m").exec(stdout);
    return m ? m[1] : null;
  };
  const runs = grab("runs");
  return {
    state: grab("state"),
    lastExitCode: grab("last exit code"),
    runs: runs !== null && /^\d+$/.test(runs) ? Number(runs) : null,
  };
}
