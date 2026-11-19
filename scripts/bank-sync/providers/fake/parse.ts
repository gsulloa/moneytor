// Normalizador puro del proveedor "fake" (JSON local).
import { z } from "zod";
import { addDays } from "../../../../src/lib/periods.ts";
import { isValidIsoDate } from "../../../../src/lib/transactions.ts";
import { BankSyncError } from "../../core/errors.ts";
import type {
  DateRange,
  ExternalAccount,
  ExternalAccountKind,
  ExternalMovement,
  ProviderBalance,
} from "../../core/provider.ts";
import { normalizeDescription } from "../../core/text.ts";

const movementSchema = z
  .strictObject({
    id: z.string().min(1),
    date: z
      .string()
      .refine(isValidIsoDate, { error: "date inválida (AAAA-MM-DD)" })
      .optional(),
    daysAgo: z.number().int().min(0).max(365).optional(),
    amount: z.union([z.string().regex(/^\d+$/), z.number().int().positive()]),
    direction: z.enum(["in", "out"]),
    description: z.string(),
    status: z.enum(["posted", "pending"]).default("posted"),
    installments: z
      .strictObject({ current: z.number().int().min(1), total: z.number().int().min(1) })
      .optional(),
    counterparty: z
      .strictObject({ name: z.string().optional(), accountRef: z.string().optional() })
      .optional(),
  })
  .refine((m) => (m.date === undefined) !== (m.daysAgo === undefined), {
    error: "Usa exactamente uno entre date y daysAgo",
  });

const balanceSchema = z.union([
  z.strictObject({ kind: z.literal("balance"), amount: z.string().regex(/^-?\d+$/) }),
  z.strictObject({
    kind: z.literal("card"),
    used: z.string().regex(/^-?\d+$/),
    available: z.string().regex(/^\d+$/).optional(),
    limit: z.string().regex(/^\d+$/).optional(),
  }),
]);

const accountSchema = z.strictObject({
  ref: z.string().min(1),
  name: z.string().min(1),
  kind: z.enum(["checking", "savings", "credit_card", "wallet"]),
  currency: z.string(),
  number: z.string().optional(),
  balance: balanceSchema.optional(),
  movements: z.array(movementSchema),
});

const fileSchema = z.strictObject({
  holder: z.strictObject({ name: z.string(), rut: z.string() }).optional(),
  accounts: z.array(accountSchema),
});

export type FakeMovement = z.infer<typeof movementSchema>;
export type FakeAccount = {
  ref: string;
  name: string;
  kind: ExternalAccountKind;
  currency: string;
  number?: string;
  balance?: z.infer<typeof balanceSchema>;
  movements: FakeMovement[];
};
export type FakeFile = { holder?: { name: string; rut: string }; accounts: FakeAccount[] };

export function parseFakeFile(text: string): FakeFile {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new BankSyncError(
      "config",
      `Archivo fake inválido: JSON roto (${e instanceof Error ? e.message : String(e)})`,
    );
  }
  const parsed = fileSchema.safeParse(json);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(raíz)"}: ${i.message}`)
      .join("; ");
    throw new BankSyncError("config", `Archivo fake inválido: ${detail}`);
  }
  return parsed.data;
}

export function fakeAccounts(file: FakeFile): ExternalAccount[] {
  return file.accounts.map((a) => ({
    ref: a.ref,
    name: a.name,
    kind: a.kind,
    currency: a.currency,
  }));
}

/** Movimientos de `ref` con fecha = date ?? addDays(range.to, -daysAgo), filtrados a [from, to]. */
export function fakeMovementsFor(
  file: FakeFile,
  ref: string,
  range: DateRange,
): ExternalMovement[] {
  const account = file.accounts.find((a) => a.ref === ref);
  if (!account) return [];
  const out: ExternalMovement[] = [];
  for (const m of account.movements) {
    const date = m.date ?? addDays(range.to, -(m.daysAgo ?? 0));
    if (date < range.from || date > range.to) continue;
    out.push({
      externalId: m.id,
      date,
      amountMinor: BigInt(m.amount),
      direction: m.direction,
      description: normalizeDescription(m.description),
      status: m.status,
      counterparty: m.counterparty,
      installments: m.installments,
      raw: m,
    });
  }
  return out;
}

/** Saldos informados por el archivo (#116), para probar el flujo de punta a punta. */
export function fakeBalances(file: FakeFile): ProviderBalance[] {
  const out: ProviderBalance[] = [];
  for (const a of file.accounts) {
    const b = a.balance;
    if (!b) continue;
    out.push({
      ref: a.ref,
      report:
        b.kind === "balance"
          ? { kind: "balance", balanceMinor: BigInt(b.amount) }
          : {
              kind: "card",
              usedMinor: BigInt(b.used),
              availableMinor: b.available === undefined ? null : BigInt(b.available),
              limitMinor: b.limit === undefined ? null : BigInt(b.limit),
            },
    });
  }
  return out;
}
