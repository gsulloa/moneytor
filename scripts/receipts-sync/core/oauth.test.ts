import assert from "node:assert/strict";
import { test } from "node:test";
import { BankSyncError } from "../../bank-sync/core/errors.ts";
import {
  GMAIL_SCOPE,
  INVALID_GRANT_MESSAGE,
  TOKEN_ENDPOINT,
  buildAuthUrl,
  codeChallenge,
  createPkce,
  exchangeCode,
  parseCallback,
  refreshAccessToken,
  tokenError,
} from "./oauth.ts";

const CLIENT = { clientId: "cid", clientSecret: "csecret-value" };

function fakeFetch(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { f, calls };
}

test("codeChallenge con vector fijo", () => {
  const c = codeChallenge("dBjftJeZ4CVP-mJ92uOeQZf5YpwJm0vtqzEfR2hZv5c");
  assert.equal(c, "GnRyOIhwZaMRg4ae9ZPtSz08Dm4CBLv9jr-zku_8WdM");
  assert.ok(!c.includes("="));
});

test("createPkce", () => {
  const p = createPkce((n) => Buffer.alloc(n, 251));
  assert.equal(p.verifier.length, 64);
  assert.match(p.verifier, /^[A-Za-z0-9_-]+$/);
  assert.ok(p.state.length > 0);
});

test("buildAuthUrl", () => {
  const u = new URL(
    buildAuthUrl({ clientId: "cid", redirectUri: "http://127.0.0.1:1234", challenge: "ch", state: "st" }),
  );
  assert.equal(u.host, "accounts.google.com");
  assert.equal([...u.searchParams.keys()].length, 9);
  assert.equal(u.searchParams.get("scope"), GMAIL_SCOPE);
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("prompt"), "consent");
});

test("parseCallback", () => {
  assert.deepEqual(parseCallback("/?code=abc&state=s1", "s1"), { ok: true, code: "abc" });
  assert.equal(parseCallback("/?code=abc&state=otro", "s1").ok, false);
  assert.deepEqual(parseCallback("/?error=access_denied&state=s1", "s1"), {
    ok: false,
    error: "Google respondió: access_denied",
    fatal: true,
  });
  const other = parseCallback("/?code=abc&state=otro", "s1");
  assert.ok(!other.ok && other.fatal === false);
  const noCode = parseCallback("/?state=s1", "s1");
  assert.ok(!noCode.ok && noCode.fatal === false);
});

test("tokenError", () => {
  const g = tokenError(400, { error: "invalid_grant", error_description: "SECRETO" });
  assert.equal(g.code, "auth");
  assert.equal(g.message, INVALID_GRANT_MESSAGE);
  assert.equal(tokenError(401, { error: "invalid_client" }).code, "config");
  assert.equal(tokenError(503, null).code, "network");
  assert.equal(tokenError(400, { error: "otro" }).code, "auth");
});

test("refreshAccessToken", async () => {
  const { f, calls } = fakeFetch(200, { access_token: "acc-token" });
  const t = await refreshAccessToken(f, { ...CLIENT, refreshToken: "1//refresh" });
  assert.equal(t, "acc-token");
  assert.equal(calls[0].url, TOKEN_ENDPOINT);
  assert.equal(calls[0].init.method, "POST");
  assert.equal((calls[0].init.body as URLSearchParams).get("grant_type"), "refresh_token");
});

test("refreshAccessToken con invalid_grant no filtra secretos", async () => {
  const { f } = fakeFetch(400, { error: "invalid_grant", error_description: "SECRETO" });
  await assert.rejects(
    refreshAccessToken(f, { ...CLIENT, refreshToken: "1//refresh" }),
    (e) =>
      e instanceof BankSyncError &&
      e.code === "auth" &&
      !e.message.includes("SECRETO") &&
      !e.message.includes("1//refresh"),
  );
});

test("exchangeCode valida refresh token y scope", async () => {
  const p = { ...CLIENT, code: "c", verifier: "v", redirectUri: "http://127.0.0.1:1" };
  await assert.rejects(
    exchangeCode(fakeFetch(200, { access_token: "a", scope: GMAIL_SCOPE }).f, p),
    (e) => e instanceof BankSyncError && e.code === "auth",
  );
  await assert.rejects(
    exchangeCode(fakeFetch(200, { access_token: "a", refresh_token: "r", scope: "email" }).f, p),
    (e) => e instanceof BankSyncError && e.code === "auth",
  );
  const ok = await exchangeCode(
    fakeFetch(200, { access_token: "a", refresh_token: "r", scope: `email ${GMAIL_SCOPE}` }).f,
    p,
  );
  assert.deepEqual(ok, { refreshToken: "r", accessToken: "a" });
});
