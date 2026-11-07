// Proveedor de prueba: lee cuentas y movimientos de un JSON local (sin red ni navegador).
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BankSyncError } from "../../core/errors.ts";
import type { BankProvider } from "../../core/provider.ts";
import { fakeAccounts, fakeMovementsFor, parseFakeFile } from "./parse.ts";
import type { FakeFile } from "./parse.ts";

export function createFakeProvider(): BankProvider {
  let file: FakeFile | null = null;
  const loaded = (): FakeFile => {
    if (!file) throw new BankSyncError("provider", "El proveedor fake no inició sesión.");
    return file;
  };
  return {
    id: "fake",
    label: "Proveedor de prueba (JSON)",
    usesBrowser: false,
    params: [
      {
        name: "file",
        flag: "--file",
        env: "BANK_SYNC_FAKE_FILE",
        secret: false,
        required: true,
        description: "Ruta al JSON con cuentas y movimientos (p. ej. fixtures/fake.json)",
      },
      {
        name: "rut",
        flag: "--rut",
        env: "FAKE_RUT",
        secret: false,
        required: false,
        description: "RUT simulado (solo para probar el enmascarado)",
      },
      {
        name: "password",
        flag: "--password",
        env: "FAKE_PASSWORD",
        secret: true,
        required: false,
        description: "Clave simulada (solo para probar el enmascarado)",
      },
    ],
    async login(ctx, creds) {
      const requested = creds.file ?? "";
      const candidates = [
        resolve(process.cwd(), requested),
        resolve(process.cwd(), "scripts/bank-sync", requested),
      ];
      const path = candidates.find((p) => requested !== "" && existsSync(p));
      if (!path) throw new BankSyncError("config", `No existe el archivo ${requested}.`);
      const text = readFileSync(path, "utf8");
      file = parseFakeFile(text);
      if (file.holder) ctx.redact(file.holder.name, file.holder.rut);
      for (const a of file.accounts) if (a.number) ctx.redact(a.number);
      await ctx.capture.save("fixture", JSON.parse(text));
      // A propósito: el logger enmascara RUT y secretos; ver docs/bank-sync.md.
      ctx.log.info(`Login simulado (rut ${creds.rut ?? "-"}, clave ${creds.password ?? "-"}).`);
    },
    async listAccounts() {
      return fakeAccounts(loaded());
    },
    async fetchMovements(_ctx, account, range) {
      return fakeMovementsFor(loaded(), account.ref, range);
    },
  };
}
