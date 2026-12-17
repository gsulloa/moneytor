import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { MAX_DIAG_ARIA, createDiagnostics, describeAge, diagnosticsToDelete, rotateDiagnostics, safeUrlPath, sanitizeDiagHtml } from "./diagnostics.ts";
import type { Logger } from "./provider.ts";
import { createSecretScrubber } from "./secrets.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "bs-diag-"));
  dirs.push(d);
  return d;
}
function logger(): Logger & { warns: string[] } {
  const warns: string[] = [];
  return {
    warns,
    info: () => undefined,
    warn: (m) => void warns.push(m),
    error: () => undefined,
    debug: () => undefined,
  };
}
const now = () => new Date(2026, 10, 11, 9, 30, 0);
const mode = (p: string) => statSync(p).mode & 0o777;
function make(root: string, log = logger(), scrubber = createSecretScrubber()) {
  return createDiagnostics({ root, providerId: "falabella", scrubber, log, now });
}

test("save escribe meta.json y page.txt en la carpeta del caso", async () => {
  const root = tmp();
  const shown = await make(root).save({ name: "home-maintenance", meta: { verdict: "x" }, text: "hola" });
  assert.equal(shown, ".bank-sync/diagnostics/falabella-20261111-093000-home-maintenance");
  const dir = join(root, shown as string);
  assert.ok(existsSync(join(dir, "meta.json")));
  assert.equal(readFileSync(join(dir, "page.txt"), "utf8"), "hola");
  assert.ok(!existsSync(join(dir, "page.html")));
});

test("permisos: carpeta 0700 y archivos 0600", async () => {
  const root = tmp();
  const shown = (await make(root).save({
    name: "caso",
    meta: {},
    text: "x",
    screenshot: new Uint8Array([1, 2, 3]),
  })) as string;
  const dir = join(root, shown);
  assert.equal(mode(dir), 0o700);
  for (const f of ["meta.json", "page.txt", "screenshot.png"]) assert.equal(mode(join(dir, f)), 0o600);
});

test("page.txt y meta.json muestran el texto tal cual y ocultan secretos", async () => {
  const root = tmp();
  const scrubber = createSecretScrubber();
  scrubber.addSecret("hunter22xyz");
  const shown = (await make(root, logger(), scrubber).save({
    name: "caso",
    meta: { title: "Cliente 11.111.111-1", password: "otra" },
    text: "RUT 11.111.111-1 y correo persona@example.com clave hunter22xyz",
  })) as string;
  const page = readFileSync(join(root, shown, "page.txt"), "utf8");
  assert.ok(page.includes("11.111.111-1"));
  assert.ok(page.includes("persona@example.com"));
  assert.ok(!page.includes("hunter22xyz"));
  const meta = readFileSync(join(root, shown, "meta.json"), "utf8");
  assert.ok(meta.includes("11.111.111-1"));
  assert.equal(JSON.parse(meta).password, "***");
});

test("screenshot.png solo existe si hay bytes", async () => {
  const root = tmp();
  const a = (await make(root).save({ name: "a", meta: {}, text: "", screenshot: null })) as string;
  assert.ok(!existsSync(join(root, a, "screenshot.png")));
  const b = (await make(root).save({ name: "b", meta: {}, text: "", screenshot: new Uint8Array([9]) })) as string;
  assert.ok(existsSync(join(root, b, "screenshot.png")));
});

test("texto largo se trunca y se marca", async () => {
  const root = tmp();
  const shown = (await make(root).save({ name: "t", meta: {}, text: "a".repeat(25_000) })) as string;
  const page = readFileSync(join(root, shown, "page.txt"), "utf8");
  assert.ok(page.includes("texto truncado a 20000 caracteres"));
  assert.ok(page.length < 20_100);
  const meta = JSON.parse(readFileSync(join(root, shown, "meta.json"), "utf8")) as { textTruncated: boolean };
  assert.equal(meta.textTruncated, true);
});

test("nunca lanza: devuelve null y avisa", async () => {
  const root = tmp();
  const file = join(root, "archivo");
  writeFileSync(file, "x");
  const log = logger();
  assert.equal(await make(file, log).save({ name: "c", meta: {}, text: "x" }), null);
  assert.equal(log.warns.length, 1);
});

test("safeUrlPath quita query, hash e ids", () => {
  assert.equal(
    safeUrlPath("https://www.example.cl/web/app?x=1#y"),
    "www.example.cl/web/app",
  );
  assert.equal(safeUrlPath("https://example.cl/a;jsessionid=ABC/b"), "example.cl/a/b");
  assert.equal(safeUrlPath("https://example.cl/a/a1b2c3d4e5f6g7h8i9/b"), "example.cl/a/:id/b");
  assert.equal(safeUrlPath("about:blank"), "about:blank");
  assert.equal(safeUrlPath("no es url"), "(desconocida)");
});

test("describeAge", () => {
  assert.equal(describeAge(5 * 60_000), "5 min");
  assert.equal(describeAge(12.5 * 3_600_000), "12 h");
  assert.equal(describeAge(72 * 3_600_000), "3 d");
  assert.equal(describeAge(-1), "0 min");
});

test("diagnosticsToDelete: solo fechas válidas anteriores al corte", () => {
  assert.deepEqual(
    diagnosticsToDelete(
      [
        "falabella-20261001-093000-aviso-x",
        "santander-es-20261109-120000-home-antibot",
        "falabella-20261110-090000",
        "notas.txt",
        "falabella-20261399-000000-x",
      ],
      "2026-11-10",
      14,
    ),
    ["falabella-20261001-093000-aviso-x"],
  );
});

test("rotateDiagnostics: borra la carpeta vieja y conserva archivos sueltos y recientes", () => {
  const root = tmp();
  const dir = join(root, ".bank-sync", "diagnostics");
  assert.deepEqual(rotateDiagnostics(root, "2026-11-10", 14), { deleted: [] });
  mkdirSync(join(dir, "falabella-20261001-093000-aviso"), { recursive: true });
  writeFileSync(join(dir, "falabella-20261001-093000-aviso", "meta.json"), "{}");
  mkdirSync(join(dir, "falabella-20261109-093000-aviso"), { recursive: true });
  writeFileSync(join(dir, "falabella-20261001-093000-x.txt"), "x");
  const r = rotateDiagnostics(root, "2026-11-10", 14);
  assert.deepEqual(r.deleted, ["falabella-20261001-093000-aviso"]);
  assert.equal(existsSync(join(dir, "falabella-20261001-093000-aviso")), false);
  assert.equal(existsSync(join(dir, "falabella-20261109-093000-aviso")), true);
  assert.equal(existsSync(join(dir, "falabella-20261001-093000-x.txt")), true);
});

test("save con html escribe section.html 0600, sin style y con secretos ocultos", async () => {
  const root = tmp();
  const scrubber = createSecretScrubber();
  scrubber.addSecret("sekreto-123");
  const shown = (await make(root, logger(), scrubber).save({
    name: "con-html",
    meta: {},
    text: "x",
    html: "<style>.a{}</style><div>hola sekreto-123</div>",
  })) as string;
  const f = join(root, shown, "section.html");
  assert.equal(mode(f), 0o600);
  const body = readFileSync(f, "utf8");
  assert.ok(!body.includes("<style"));
  assert.ok(!body.includes("sekreto-123"));
  assert.ok(body.includes("hola"));
});

test("save con aria escribe aria.yml 0600 con secretos ocultos", async () => {
  const root = tmp();
  const scrubber = createSecretScrubber();
  scrubber.addSecret("sekreto-123");
  const shown = (await make(root, logger(), scrubber).save({
    name: "con-aria",
    meta: {},
    text: "x",
    aria: "- button \"Cuentas\" sekreto-123",
  })) as string;
  const f = join(root, shown, "aria.yml");
  assert.equal(mode(f), 0o600);
  const body = readFileSync(f, "utf8");
  assert.ok(!body.includes("sekreto-123"));
  assert.ok(body.includes("Cuentas"));
  const meta = JSON.parse(readFileSync(join(root, shown, "meta.json"), "utf8"));
  assert.equal(meta.ariaTruncated, false);
});

test("aria.yml recorta query y fragmento de las líneas /url:", async () => {
  const root = tmp();
  const shown = (await make(root, logger(), createSecretScrubber()).save({
    name: "aria-url",
    meta: {},
    text: "x",
    aria: '- link "Cuentas":\n  - /url: /oneweb/accounts?sid=inventado-999#frag\n  - /url: https://example.test/a',
  })) as string;
  const body = readFileSync(join(root, shown, "aria.yml"), "utf8");
  assert.ok(!body.includes("inventado-999"));
  assert.ok(!body.includes("frag"));
  assert.ok(body.includes("/url: /oneweb/accounts\n"));
  assert.ok(body.includes("/url: https://example.test/a"));
});

test("aria largo se trunca y marca ariaTruncated", async () => {
  const root = tmp();
  const shown = (await make(root).save({
    name: "aria-largo",
    meta: {},
    text: "x",
    aria: "a".repeat(MAX_DIAG_ARIA + 10),
  })) as string;
  const body = readFileSync(join(root, shown, "aria.yml"), "utf8");
  assert.ok(body.includes("truncado"));
  assert.ok(body.length < MAX_DIAG_ARIA + 100);
  const meta = JSON.parse(readFileSync(join(root, shown, "meta.json"), "utf8"));
  assert.equal(meta.ariaTruncated, true);
});

test("sin aria no crea aria.yml", async () => {
  const root = tmp();
  const shown = (await make(root).save({ name: "sin-aria", meta: {}, text: "x" })) as string;
  assert.ok(!existsSync(join(root, shown, "aria.yml")));
});

test("save sin html no crea section.html", async () => {
  const root = tmp();
  const shown = (await make(root).save({ name: "sin-html", meta: {}, text: "x" })) as string;
  assert.ok(!existsSync(join(root, shown, "section.html")));
});

test("sanitizeDiagHtml quita ruido, enmascara values y trunca", () => {
  const html =
    '<style>.x{}</style><script>a()</script><!-- c --><div _ngcontent-abc-c1="" _nghost-x-c2="">a</div>\n  <input value="secreto">';
  const out = sanitizeDiagHtml(html, 1000);
  assert.ok(!/style|script|<!--|_ng|secreto/.test(out), out);
  assert.ok(out.includes('value="…"'));
  assert.ok(out.includes("</div><input"));
  const cut = sanitizeDiagHtml("<p>" + "a".repeat(100) + "</p>", 10);
  assert.ok(cut.includes("HTML truncado a 10 caracteres"));
});

test("extraAria escribe aria-promo.yml y aria-nav.yml 0600 con secretos ocultos y sin query en /url:", async () => {
  const root = tmp();
  const scrubber = createSecretScrubber();
  scrubber.addSecret("sekreto-123");
  const shown = (await make(root, logger(), scrubber).save({
    name: "extra-aria",
    meta: {},
    text: "x",
    extraAria: {
      promo: '- dialog "Aviso" sekreto-123',
      nav: '- link "Cuentas":\n  - /url: /oneweb/accounts?sid=inventado-999',
    },
  })) as string;
  for (const f of ["aria-promo.yml", "aria-nav.yml"]) {
    assert.equal(mode(join(root, shown, f)), 0o600);
  }
  assert.ok(!readFileSync(join(root, shown, "aria-promo.yml"), "utf8").includes("sekreto-123"));
  assert.ok(!readFileSync(join(root, shown, "aria-nav.yml"), "utf8").includes("inventado-999"));
  const meta = JSON.parse(readFileSync(join(root, shown, "meta.json"), "utf8"));
  assert.deepEqual(meta.ariaExtra, ["promo", "nav"]);
});

test("extraAria: claves inválidas o vacías se ignoran", async () => {
  const root = tmp();
  const shown = (await make(root, logger(), createSecretScrubber()).save({
    name: "extra-aria-mal",
    meta: {},
    text: "x",
    extraAria: { "../x": "a", nav: "" },
  })) as string;
  assert.ok(!existsSync(join(root, shown, "aria-nav.yml")));
  assert.ok(!existsSync(join(root, "x.yml")));
  const meta = JSON.parse(readFileSync(join(root, shown, "meta.json"), "utf8"));
  assert.equal(meta.ariaExtra, undefined);
});
