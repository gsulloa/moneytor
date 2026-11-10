// Horarios HH:MM del agendador. Puro.
import { MAX_TIMES_PER_DAY } from "./constants.ts";

export type CalendarTime = { hour: number; minute: number };

export function parseTimes(
  input: string,
): { ok: true; times: CalendarTime[] } | { ok: false; error: string } {
  const parts = input
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  if (parts.length === 0) return { ok: false, error: "Indica al menos un horario (HH:MM)." };
  const seen = new Map<number, CalendarTime>();
  for (const s of parts) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(s);
    const hour = m ? Number(m[1]) : -1;
    const minute = m ? Number(m[2]) : -1;
    if (!m || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      return { ok: false, error: `Horario inválido «${s}» (usa HH:MM, por ejemplo 09:30).` };
    }
    seen.set(hour * 60 + minute, { hour, minute });
  }
  if (seen.size > MAX_TIMES_PER_DAY) {
    return {
      ok: false,
      error: `Máximo ${MAX_TIMES_PER_DAY} horarios al día: cada corrida inicia sesión en el banco.`,
    };
  }
  const times = [...seen.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t);
  return { ok: true, times };
}

export function formatTime(t: CalendarTime): string {
  return `${String(t.hour).padStart(2, "0")}:${String(t.minute).padStart(2, "0")}`;
}

export function nextRunAfter(
  times: CalendarTime[],
  now: CalendarTime,
): { time: CalendarTime; tomorrow: boolean } {
  const nowMin = now.hour * 60 + now.minute;
  const next = times.find((t) => t.hour * 60 + t.minute > nowMin);
  if (next) return { time: next, tomorrow: false };
  return { time: times[0], tomorrow: true };
}

export function describeNextRun(times: CalendarTime[], now: CalendarTime): string {
  const { time, tomorrow } = nextRunAfter(times, now);
  return `${tomorrow ? "mañana" : "hoy"} a las ${formatTime(time)}`;
}
