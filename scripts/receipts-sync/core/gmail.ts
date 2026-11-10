// Gmail por REST (fetch inyectado): búsqueda, descarga de adjuntos PDF en memoria y mapeo de errores.
import { APP_TIME_ZONE, addDays } from "../../../src/lib/periods.ts";
import { getReceiptFormat } from "../../../src/lib/receipt-formats/index.ts";
import type { ReceiptMerchantId } from "../../../src/lib/receipt-formats/index.ts";
import { BankSyncError } from "../../bank-sync/core/errors.ts";
import { AUTH_HINT } from "./keychain.ts";

export const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
export const MAX_MESSAGES = 500;
export const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
export const RETRY_DELAY_MS = 2000;
export const GMAIL_SEARCH: Record<ReceiptMerchantId, { keyword: string; from: string | null }> = {
  mercadona: { keyword: "mercadona", from: null }, // remitente POR VERIFICAR (docs/receipts.md §10.1)
};

export type ReceiptAttachment = {
  sourceId: string;
  filename: string;
  receivedAt: string; // ISO
  bytes: Uint8Array;
};
export interface ReceiptSource {
  /** Entrega los adjuntos de a uno: la fuente no acumula PDFs en memoria. */
  listReceipts(
    q: { merchant: ReceiptMerchantId; since: string; until: string },
    onAttachment: (a: ReceiptAttachment) => Promise<void>,
  ): Promise<{ messages: number; skipped: number }>;
}

/** Instante UTC (en segundos) de las 00:00 de `date` en la zona. */
export function zonedMidnightEpochSeconds(date: string, timeZone: string = APP_TIME_ZONE): number {
  const [y, m, d] = date.split("-").map(Number);
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });
  const offsetAt = (ms: number): number => {
    const parts = Object.fromEntries(
      fmt.formatToParts(new Date(ms)).map((p) => [p.type, Number(p.value)]),
    );
    const local = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    return local - Math.floor(ms / 1000) * 1000;
  };
  const guess = Date.UTC(y, m - 1, d);
  let result = guess - offsetAt(guess);
  result = guess - offsetAt(result);
  return result / 1000;
}

export function buildGmailQuery(p: {
  keyword: string;
  from: string | null;
  since: string;
  until: string;
}): string {
  return [
    p.from ? `from:(${p.from})` : null,
    p.keyword,
    "has:attachment",
    "filename:pdf",
    `after:${zonedMidnightEpochSeconds(p.since)}`,
    `before:${zonedMidnightEpochSeconds(addDays(p.until, 1))}`,
  ]
    .filter(Boolean)
    .join(" ");
}

export type GmailPart = {
  partId?: string;
  mimeType?: string;
  filename?: string;
  body?: { attachmentId?: string; size?: number; data?: string };
  parts?: GmailPart[];
};
export type PdfPartRef = {
  filename: string;
  partId: string | null;
  attachmentId: string | null;
  inlineData: string | null;
  size: number;
};

export function findPdfParts(
  payload: GmailPart | undefined,
  nameRe: RegExp,
): { parts: PdfPartRef[]; tooLarge: number } {
  const parts: PdfPartRef[] = [];
  let tooLarge = 0;
  const visit = (p: GmailPart | undefined): void => {
    if (!p) return;
    if (p.mimeType === "application/pdf" && nameRe.test((p.filename ?? "").normalize("NFC"))) {
      const size = p.body?.size ?? 0;
      if (size > MAX_ATTACHMENT_BYTES) {
        tooLarge++;
      } else {
        const attachmentId = p.body?.attachmentId ?? null;
        const inlineData = attachmentId ? null : (p.body?.data ?? null);
        if (attachmentId !== null || inlineData !== null) {
          parts.push({
            filename: p.filename ?? "",
            partId: p.partId ?? null,
            attachmentId,
            inlineData,
            size,
          });
        }
      }
    }
    for (const child of p.parts ?? []) visit(child);
  };
  visit(payload);
  return { parts, tooLarge };
}

export function decodeBase64Url(data: string): Uint8Array {
  return new Uint8Array(Buffer.from(data, "base64url"));
}

export function gmailHttpError(status: number): BankSyncError {
  if (status === 401 || status === 403) {
    return new BankSyncError("auth", `Gmail rechazó el acceso (HTTP ${status}). ${AUTH_HINT}`);
  }
  if (status === 429 || status >= 500) {
    return new BankSyncError("network", `Gmail no respondió (HTTP ${status}). Intenta más tarde.`);
  }
  return new BankSyncError("provider", `Gmail respondió HTTP ${status}.`);
}

export function createGmailSource(deps: {
  accessToken: string;
  fetch: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}): ReceiptSource {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  async function attempt(url: string): Promise<Response | "threw"> {
    try {
      return await deps.fetch(url, { headers: { authorization: `Bearer ${deps.accessToken}` } });
    } catch {
      return "threw";
    }
  }
  const transient = (r: Response | "threw") =>
    r === "threw" || r.status === 429 || r.status >= 500;

  async function getJson(url: string): Promise<Record<string, unknown>> {
    let res = await attempt(url);
    if (transient(res)) {
      await sleep(RETRY_DELAY_MS);
      res = await attempt(url);
    }
    if (res === "threw") throw new BankSyncError("network", "No se pudo conectar con Gmail.");
    if (!res.ok) throw gmailHttpError(res.status);
    const json: unknown = await res.json().catch(() => null);
    if (json === null || typeof json !== "object") {
      throw new BankSyncError("provider", "Gmail devolvió una respuesta inesperada.");
    }
    return json as Record<string, unknown>;
  }

  return {
    async listReceipts({ merchant, since, until }, onAttachment) {
      const q = buildGmailQuery({ ...GMAIL_SEARCH[merchant], since, until });
      const ids: string[] = [];
      let pageToken: string | null = null;
      do {
        const params = new URLSearchParams({ q, maxResults: "100" });
        if (pageToken) params.set("pageToken", pageToken);
        const json = await getJson(`${GMAIL_API}/messages?${params.toString()}`);
        const messages = Array.isArray(json.messages) ? (json.messages as { id?: unknown }[]) : [];
        for (const m of messages) if (typeof m.id === "string") ids.push(m.id);
        if (ids.length > MAX_MESSAGES) {
          throw new BankSyncError(
            "usage",
            `La búsqueda trae más de ${MAX_MESSAGES} correos. Usa un rango más corto con --since/--until.`,
          );
        }
        pageToken = typeof json.nextPageToken === "string" ? json.nextPageToken : null;
      } while (pageToken);

      const nameRe = getReceiptFormat(merchant).attachmentNameRe;
      let skipped = 0;
      for (const id of ids) {
        const msg = await getJson(`${GMAIL_API}/messages/${encodeURIComponent(id)}?format=full`);
        const found = findPdfParts(msg.payload as GmailPart | undefined, nameRe);
        skipped += found.tooLarge;
        const internal = Number(msg.internalDate);
        const receivedAt = new Date(Number.isFinite(internal) ? internal : 0).toISOString();
        for (const part of found.parts) {
          let bytes: Uint8Array;
          if (part.attachmentId !== null) {
            const att = await getJson(
              `${GMAIL_API}/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(part.attachmentId)}`,
            );
            bytes = decodeBase64Url(typeof att.data === "string" ? att.data : "");
          } else {
            bytes = decodeBase64Url(part.inlineData ?? "");
          }
          if (bytes.length > MAX_ATTACHMENT_BYTES) {
            skipped++;
            continue;
          }
          // De a un adjunto: se descarga, se procesa y se suelta (máx. 2 MB en memoria a la vez).
          await onAttachment({
            sourceId: `gmail:${id}:${part.attachmentId ?? part.partId ?? "inline"}`,
            filename: part.filename,
            receivedAt,
            bytes,
          });
        }
      }
      deps.log?.(`Correos encontrados: ${ids.length}`);
      return { messages: ids.length, skipped };
    },
  };
}
