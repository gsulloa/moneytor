import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { createDiagnostics, describeAge, diagnosticsToDelete, rotateDiagnostics, safeUrlPath } from "./diagnostics.ts";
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
