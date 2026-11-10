import assert from "node:assert/strict";
import { test } from "node:test";
import { BankSyncError } from "../../bank-sync/core/errors.ts";
import {
  GMAIL_API,
  GMAIL_SEARCH,
  MAX_ATTACHMENT_BYTES,
  buildGmailQuery,
  createGmailSource,
  decodeBase64Url,
  findPdfParts,
  gmailErrorReason,
  gmailHttpError,
  isGmailRateLimit,
  parseRetryAfterMs,
  zonedMidnightEpochSeconds,
} from "./gmail.ts";
import type { GmailPart } from "./gmail.ts";

const NAME_RE = /^\d{8} Mercadona .*\.pdf$/;
const GOOD = "20260105 Mercadona 12,34 €.pdf";
const TOKEN = "ya29.token-secreto";

test("zonedMidnightEpochSeconds (Madrid)", () => {
  assert.equal(zonedMidnightEpochSeconds("2026-01-02"), Date.UTC(2026, 0, 1, 23) / 1000);
  assert.equal(zonedMidnightEpochSeconds("2026-07-01"), Date.UTC(2026, 5, 30, 22) / 1000);
  assert.equal(zonedMidnightEpochSeconds("2026-03-29"), Date.UTC(2026, 2, 28, 23) / 1000);
});

test("buildGmailQuery", () => {
  const q = buildGmailQuery({ keyword: "mercadona", from: null, since: "2026-01-02", until: "2026-01-03" });
  assert.equal(
    q,
    `mercadona has:attachment filename:pdf after:${Date.UTC(2026, 0, 1, 23) / 1000} before:${Date.UTC(2026, 0, 3, 23) / 1000}`,
  );
  const withFrom = buildGmailQuery({ keyword: "mercadona", from: "a@b.es", since: "2026-01-02", until: "2026-01-03" });
  assert.equal(
    withFrom,
    `from:(a@b.es) has:attachment filename:pdf after:${Date.UTC(2026, 0, 1, 23) / 1000} before:${Date.UTC(2026, 0, 3, 23) / 1000}`,
  );
  assert.equal(GMAIL_SEARCH.mercadona.from, "ticket_digital@mail.mercadona.com");
});

test("findPdfParts", () => {
  const payload: GmailPart = {
    mimeType: "multipart/mixed",
    parts: [
      {
        mimeType: "multipart/related",
        parts: [{ mimeType: "application/pdf", filename: GOOD, partId: "1", body: { attachmentId: "A1", size: 100 } }],
      },
      { mimeType: "application/pdf", filename: "otro.pdf", body: { attachmentId: "A2", size: 100 } },
      { mimeType: "image/png", filename: GOOD, body: { attachmentId: "A3", size: 100 } },
      {
        mimeType: "application/pdf",
        filename: GOOD,
        body: { attachmentId: "A4", size: MAX_ATTACHMENT_BYTES + 1 },
      },
      { mimeType: "application/pdf", filename: GOOD, partId: "5", body: { data: "SGVsbG8", size: 5 } },
    ],
  };
  const r = findPdfParts(payload, NAME_RE);
  assert.equal(r.tooLarge, 1);
  assert.equal(r.parts.length, 2);
  assert.equal(r.parts[0].attachmentId, "A1");
  assert.equal(r.parts[1].inlineData, "SGVsbG8");
});

test("decodeBase64Url", () => {
  assert.deepEqual([...decodeBase64Url("SGVsbG8_-w")], [72, 101, 108, 108, 111, 63, 251]);
});

test("gmailHttpError", () => {
  assert.deepEqual(
    [401, 403, 429, 500, 404].map((s) => gmailHttpError(s).code),
    ["auth", "auth", "network", "network", "provider"],
  );
  for (const reason of ["rateLimitExceeded", "userRateLimitExceeded"]) {
    const e = gmailHttpError(403, reason);
    assert.equal(e.code, "network");
    assert.ok(e.message.includes("cuota") && e.message.includes("Espera un minuto"));
    assert.ok(!e.message.includes("receipts-sync auth"));
  }
  assert.equal(gmailHttpError(403, "insufficientPermissions").code, "auth");
  assert.ok(gmailHttpError(429).message.includes("cuota"));
  assert.ok(isGmailRateLimit(429, null));
  assert.ok(!isGmailRateLimit(403, null));
});

test("gmailErrorReason", () => {
  assert.equal(
    gmailErrorReason({ error: { code: 403, errors: [{ reason: "rateLimitExceeded" }] } }),
    "rateLimitExceeded",
  );
  assert.equal(
    gmailErrorReason({ error: { details: [{ reason: "RATE_LIMIT_EXCEEDED" }] } }),
    "RATE_LIMIT_EXCEEDED",
  );
  for (const bad of [null, "x", {}]) assert.equal(gmailErrorReason(bad), null);
});

test("parseRetryAfterMs", () => {
  assert.equal(parseRetryAfterMs("7", 0), 7000);
  const now = Date.UTC(2026, 0, 1);
  assert.equal(parseRetryAfterMs(new Date(now + 10_000).toUTCString(), now), 10000);
  assert.equal(parseRetryAfterMs("abc", 0), null);
  assert.equal(parseRetryAfterMs(null, 0), null);
});

type Handler = (
  url: string,
  n: number,
) => { status: number; body: unknown; headers?: Record<string, string> } | "throw";

function makeSource(
  handler: Handler,
  opts: {
    sleeps?: number[];
    minIntervalMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  } = {},
) {
  const urls: string[] = [];
  const headers: string[] = [];
  const counts = new Map<string, number>();
  const f = (async (url: string, init?: RequestInit) => {
    urls.push(url);
    headers.push(String((init?.headers as Record<string, string>)?.authorization));
    const n = (counts.get(url) ?? 0) + 1;
    counts.set(url, n);
    const r = handler(url, n);
    if (r === "throw") throw new Error("boom");
    return new Response(JSON.stringify(r.body), { status: r.status, headers: r.headers });
  }) as unknown as typeof fetch;
  const source = createGmailSource({
    accessToken: TOKEN,
    fetch: f,
    sleep: opts.sleep ?? (async (ms) => void opts.sleeps?.push(ms)),
    minIntervalMs: opts.minIntervalMs ?? 0,
    now: opts.now,
  });
  return { source, urls, headers };
}

const RANGE = { merchant: "mercadona", since: "2026-01-01", until: "2026-01-31" } as const;

test("createGmailSource: paginación, adjunto y header", async () => {
  const { source, urls, headers } = makeSource((url) => {
    if (url.includes("/messages?") && !url.includes("pageToken")) {
      return { status: 200, body: { messages: [{ id: "m1" }], nextPageToken: "P2" } };
    }
    if (url.includes("pageToken=P2")) return { status: 200, body: { messages: [{ id: "m2" }] } };
    if (url.includes("/attachments/")) return { status: 200, body: { data: "SGVsbG8" } };
    if (url.includes("/messages/m1?")) {
      return {
        status: 200,
        body: {
          internalDate: "1767614400000",
          payload: { mimeType: "application/pdf", filename: GOOD, body: { attachmentId: "A1", size: 5 } },
        },
      };
    }
    return { status: 200, body: { internalDate: "1767614400000", payload: { mimeType: "text/plain" } } };
  });
  const got: { sourceId: string; text: string }[] = [];
  const r = await source.listReceipts(RANGE, async (a) => {
    got.push({ sourceId: a.sourceId, text: new TextDecoder().decode(a.bytes) });
  });
  assert.equal(r.messages, 2);
  assert.deepEqual(got, [{ sourceId: "gmail:m1:A1", text: "Hello" }]);
  assert.ok(urls.some((u) => u.startsWith(`${GMAIL_API}/messages/m1/attachments/A1`)));
  assert.ok(headers.every((h) => h === `Bearer ${TOKEN}`));
});

test("createGmailSource: reintento único en 503", async () => {
  const sleeps: number[] = [];
  const { source } = makeSource(
    (_url, n) => (n === 1 ? { status: 503, body: {} } : { status: 200, body: {} }),
    { sleeps },
  );
  const r = await source.listReceipts(RANGE, async () => {});
  assert.equal(r.messages, 0);
  assert.equal(sleeps.length, 1);
});

test("createGmailSource: errores", async () => {
  const fail = async (h: Handler) => {
    const { source } = makeSource(h);
    return source.listReceipts(RANGE, async () => {}).then(
      () => null,
      (e: unknown) => e,
    );
  };
  const e503 = await fail(() => ({ status: 503, body: {} }));
  assert.ok(e503 instanceof BankSyncError && e503.code === "network");
  const e401 = await fail(() => ({ status: 401, body: {} }));
  assert.ok(e401 instanceof BankSyncError && e401.code === "auth" && !e401.message.includes(TOKEN));
  const eThrow = await fail(() => "throw");
  assert.ok(eThrow instanceof BankSyncError && eThrow.code === "network");
  const many = await fail(() => ({
    status: 200,
    body: { messages: Array.from({ length: 501 }, (_, i) => ({ id: `m${i}` })) },
  }));
  assert.ok(many instanceof BankSyncError && many.code === "usage");
});

const RATE_BODY = { error: { code: 403, errors: [{ reason: "rateLimitExceeded" }] } };

test("createGmailSource: 403 rateLimitExceeded se reintenta y luego funciona", async () => {
  const sleeps: number[] = [];
  const { source } = makeSource(
    (_url, n) => (n <= 2 ? { status: 403, body: RATE_BODY } : { status: 200, body: {} }),
    { sleeps },
  );
  const r = await source.listReceipts(RANGE, async () => {});
  assert.equal(r.messages, 0);
  assert.deepEqual(sleeps, [2000, 4000]);
});

test("createGmailSource: cuota agotada ⇒ error de cuota (network), no auth", async () => {
  const sleeps: number[] = [];
  const { source } = makeSource(() => ({ status: 403, body: RATE_BODY }), { sleeps });
  const e = await source.listReceipts(RANGE, async () => {}).then(
    () => null,
    (x: unknown) => x,
  );
  assert.ok(e instanceof BankSyncError && e.code === "network" && e.message.includes("cuota"));
  assert.deepEqual(sleeps, [2000, 4000, 8000, 16000, 30000]);
});

test("createGmailSource: Retry-After se respeta", async () => {
  const sleeps: number[] = [];
  const { source } = makeSource(
    (_url, n) =>
      n === 1
        ? { status: 429, body: {}, headers: { "retry-after": "7" } }
        : { status: 200, body: {} },
    { sleeps },
  );
  await source.listReceipts(RANGE, async () => {});
  assert.deepEqual(sleeps, [7000]);

  const sleeps2: number[] = [];
  const { source: s2 } = makeSource(
    () => ({ status: 429, body: {}, headers: { "retry-after": "120" } }),
    { sleeps: sleeps2 },
  );
  const e = await s2.listReceipts(RANGE, async () => {}).then(
    () => null,
    (x: unknown) => x,
  );
  assert.ok(e instanceof BankSyncError && e.code === "network");
  assert.deepEqual(sleeps2, []);
});

test("createGmailSource: 403 sin motivo de cuota ⇒ auth sin reintentos", async () => {
  const sleeps: number[] = [];
  const { source } = makeSource(
    () => ({ status: 403, body: { error: { errors: [{ reason: "forbidden" }] } } }),
    { sleeps },
  );
  const e = await source.listReceipts(RANGE, async () => {}).then(
    () => null,
    (x: unknown) => x,
  );
  assert.ok(e instanceof BankSyncError && e.code === "auth");
  assert.deepEqual(sleeps, []);
});

test("createGmailSource: ritmo mínimo entre llamadas", async () => {
  let t = 0;
  const sleeps: number[] = [];
  const { source } = makeSource(
    (url) =>
      url.includes("/messages?")
        ? { status: 200, body: { messages: [{ id: "m1" }] } }
        : { status: 200, body: { internalDate: "0", payload: { mimeType: "text/plain" } } },
    {
      minIntervalMs: 250,
      now: () => t,
      sleep: async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
    },
  );
  await source.listReceipts(RANGE, async () => {});
  assert.deepEqual(sleeps, [250]);
});
