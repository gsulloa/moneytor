// Decide qué hacer con el resultado de un hijo: notificaciones, pausa y huellas vistas. Puro.
import { codeForExitCode } from "../core/errors.ts";
import type { BankSyncErrorCode } from "../core/errors.ts";
import type { HumanWaitKind, RunSummary } from "../core/events.ts";
import { REVIEWS_PATH } from "../../../src/lib/sync-reviews.ts";
import { SCHEDULE_LABELS } from "./constants.ts";
import type { SchedulableProviderId } from "./constants.ts";
import type { Notification } from "./notify.ts";
import type { PauseInfo } from "./state.ts";

export type ChildOutcome = {
  provider: SchedulableProviderId;
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  result: RunSummary | null; // del evento "result"
  errorCode: BankSyncErrorCode | "unexpected" | null; // del evento "error"
};
export type Decision = {
  notifications: Notification[];
  /** null = no hay pausa nueva */
  pause: PauseInfo | null;
  /** null = no tocar (falló antes del plan) */
  seenReviews: string[] | null;
  /** null = no tocar (sin resultado) */
  seenBalanceDiffs: string[] | null;
  code: string;
  summary: string;
};

const title = (p: SchedulableProviderId) => `moneytor · ${SCHEDULE_LABELS[p]}`;
const note = (p: SchedulableProviderId, message: string, sound: boolean): Notification => ({
  title: title(p),
  message,
  sound,
});

/** Diferencias de saldo nuevas (huellas no vistas); sin sonido (#116). */
function balanceNotification(
  p: SchedulableProviderId,
  result: RunSummary | null,
  prev: ReadonlySet<string>,
): Notification[] {
  const fresh = (result?.balanceDiffs ?? []).filter((f) => !prev.has(f)).length;
  if (fresh === 0) return [];
  return [
    note(
      p,
      `Saldo distinto al del banco en ${plural(fresh, "cuenta", "cuentas")}. Revisa Cuentas en moneytor.`,
      false,
    ),
  ];
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** #115: con revisiones guardadas en la app, apunta a la bandeja; si no, al log (ruta relativa: no hay URL base). */
export function reviewNotification(
  p: SchedulableProviderId,
  fresh: number,
  openReviews: number | null | undefined,
  logRef: string,
): Notification | null {
  if (fresh <= 0) return null;
  if (typeof openReviews === "number" && openReviews > 0) {
    return note(
      p,
      `${plural(openReviews, "movimiento", "movimientos")} por revisar en la app (${plural(fresh, "nuevo", "nuevos")}). Ábrelos en ${REVIEWS_PATH}.`,
      false,
    );
  }
  return note(
    p,
    `${plural(fresh, "movimiento nuevo", "movimientos nuevos")} en revisión. Detalle en ${logRef}.`,
    false,
  );
}

export function waitingNotification(
  provider: SchedulableProviderId,
  kind: HumanWaitKind,
  timeoutSec: number,
): Notification {
  const min = Math.round(timeoutSec / 60);
  if (kind === "second_factor") {
    return note(
      provider,
      provider === "bancochile"
        ? `Aprueba el ingreso en Mi Pass en tu celular (tienes ${min} min).`
        : provider === "santander-es"
          ? `Aprueba el acceso en Santander Key en tu teléfono (tienes ${min} min).`
          : `Completa el segundo factor (tienes ${min} min).`,
      true,
    );
  }
  if (kind === "captcha") {
    return note(provider, `Resuelve el captcha en la ventana del navegador (tienes ${min} min).`, true);
  }
  if (provider === "wise") {
    return note(
      provider,
      `Inicia sesión en Wise en la ventana de Chrome (y resuelve la verificación si aparece). Tienes ${min} min.`,
      true,
    );
  }
  return note(provider, `El banco pide un paso manual (tienes ${min} min).`, true);
}

export function preflightNotification(
  provider: SchedulableProviderId,
  kind: "missing_credentials" | "keychain_error",
): Notification {
  return kind === "missing_credentials"
    ? note(provider, "Faltan credenciales en el Llavero. Corre pnpm bank-sync:schedule install.", false)
    : note(
        provider,
        "No se pudo leer el Llavero (¿está bloqueado?). Se reintenta en la próxima corrida.",
        false,
      );
}

export function decideOutcome(
  o: ChildOutcome,
  prevSeen: readonly string[],
  ctx: { now: Date; logName: string; prevSeenBalanceDiffs?: readonly string[] },
): Decision {
  const p = o.provider;
  const code: string = o.timedOut
    ? "timeout"
    : o.aborted
      ? "interrupted"
      : (o.errorCode ?? codeForExitCode(o.exitCode));
  const seenReviews = o.result ? o.result.reviewFingerprints : null;
  const seenBalanceDiffs = o.result ? (o.result.balanceDiffs ?? []) : null;
  const prevBalance = new Set(ctx.prevSeenBalanceDiffs ?? []);
  const logRef = `.bank-sync/logs/${ctx.logName}`;
  const since = ctx.now.toISOString();
  const base = { notifications: [] as Notification[], pause: null, seenReviews, seenBalanceDiffs, code };

  switch (code) {
    case "ok": {
      const notifications: Notification[] = [];
      let summary = "Sin cambios";
      const w = o.result?.written ?? null;
      if (w && w.created + w.transfers + w.converted + w.linked > 0) {
        const parts = [
          w.created > 0 ? plural(w.created, "nuevo", "nuevos") : null,
          w.transfers > 0 ? plural(w.transfers, "transferencia", "transferencias") : null,
          w.converted > 0
            ? plural(w.converted, "convertido en transferencia", "convertidos en transferencia")
            : null,
          w.linked > 0 ? plural(w.linked, "enlazado", "enlazados") : null,
        ].filter((x): x is string => x !== null);
        summary = `Sincronizado: ${parts.join(" · ")}`;
        notifications.push(note(p, `${summary}. Deshacer en Movimientos → Importar.`, false));
      }
      if (o.result) {
        const seen = new Set(prevSeen);
        const fresh = o.result.reviewFingerprints.filter((f) => !seen.has(f)).length;
        const reviewNote = reviewNotification(p, fresh, o.result.openReviews, logRef);
        if (reviewNote) notifications.push(reviewNote);
      }
      notifications.push(...balanceNotification(p, o.result, prevBalance));
      return { ...base, notifications, summary };
    }
    case "auth":
      if (p === "wise") {
        return {
          ...base,
          notifications: [
            note(
              p,
              "La sesión de Wise expiró. No se pausa: en la próxima corrida inicia sesión en la ventana de Chrome.",
              false,
            ),
          ],
          summary: "Sesión de Wise vencida",
        };
      }
      return {
        ...base,
        notifications: [
          note(
            p,
            "Clave rechazada. Agenda pausada para este banco: mira pnpm bank-sync:schedule status.",
            true,
          ),
        ],
        pause: { since, code: "auth" },
        summary: "Clave rechazada; pausado",
      };
    case "blocked":
      return {
        ...base,
        notifications: [
          note(p, "Clave bloqueada en el banco. Agenda pausada: desbloquéala y corre a mano.", true),
        ],
        pause: { since, code: "blocked" },
        summary: "Clave bloqueada; pausado",
      };
    case "antibot":
      return {
        ...base,
        notifications: [
          note(
            p,
            "El sitio bloqueó el acceso o entregó una página incompleta (posible anti-bot). No se envió la clave ni se pausa: se reintenta en la próxima corrida. Si se repite, revisa que el banco corra con ventana (status).",
            false,
          ),
        ],
        summary: "Bloqueo anti-bot o página incompleta",
      };
    case "network":
      return {
        ...base,
        notifications: [
          note(
            p,
            "No se pudo cargar el sitio del banco (falla de red). No se pausa: se reintenta en la próxima corrida.",
            false,
          ),
        ],
        summary: "Falla de red",
      };
    case "partial": {
      const names = o.result?.missingLinked ?? [];
      const list = names.length > 0 ? `: ${names.join(", ")}` : "";
      const fresh = o.result
        ? o.result.reviewFingerprints.filter((f) => !new Set(prevSeen).has(f)).length
        : 0;
      const notifications = [
        note(
          p,
          `Sincronización parcial: no se encontró una cuenta enlazada${list}. Sus movimientos no se sincronizaron. Detalle en ${logRef}.`,
          true,
        ),
      ];
      const reviewNote = reviewNotification(p, fresh, o.result?.openReviews, logRef);
      if (reviewNote) notifications.push(reviewNote);
      notifications.push(...balanceNotification(p, o.result, prevBalance));
      return { ...base, notifications, summary: "Parcial: cuenta enlazada no encontrada" };
    }
    case "second_factor":
      return {
        ...base,
        notifications: [
          note(
            p,
            p === "wise"
              ? "No se inició sesión en Wise a tiempo. No se pausa: se reintenta en la próxima corrida."
              : p === "santander-es"
                ? "No se aprobó Santander Key a tiempo. No se pausa: se reintenta en la próxima corrida."
                : "No se completó el segundo factor. Se reintenta en la próxima corrida, o corre a mano con --headful --save-session.",
            false,
          ),
        ],
        summary: p === "wise" ? "Sin inicio de sesión en Wise" : "Segundo factor sin completar",
      };
    case "captcha":
      return {
        ...base,
        notifications: [
          note(
            p,
            `El banco pidió captcha y la corrida fue sin ventana. Pásalo a con ventana (pnpm bank-sync:schedule install --headful ${p}) para resolverlo en el navegador, o corre a mano con --headful --save-session.`,
            false,
          ),
        ],
        summary: "Captcha",
      };
    case "maintenance":
      return {
        ...base,
        notifications: [note(p, "Sitio en mantención. Se reintenta en la próxima corrida.", false)],
        summary: "Mantención",
      };
    case "timeout":
      return {
        ...base,
        notifications: [
          note(p, `La corrida superó 15 min y se cortó. Revisa ${logRef}.`, false),
        ],
        summary: "Tiempo agotado",
      };
    case "interrupted":
      return { ...base, summary: "Interrumpida" };
    default:
      return {
        ...base,
        notifications: [note(p, `Falló (${code}). Revisa ${logRef}.`, false)],
        summary: `Falló (${code})`,
      };
  }
}
