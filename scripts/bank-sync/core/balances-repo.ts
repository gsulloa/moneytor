// Consultas de saldos de bank-sync (#116). Igual que repo.ts: TODAS reciben `userId` (de --email)
// y filtran por él. Archivo aparte para no tocar repo.ts.
import { sql } from "drizzle-orm";
import { bankSyncSource } from "../../../src/lib/transaction-source.ts";
import type { ComparedSnapshot, PlannedSnapshot } from "./balances.ts";
import type { ScriptDb } from "./db.ts";
import type { ProviderId } from "./provider.ts";

/** Guarda un snapshot por (cuenta, día, fuente); el último del día gana. Devuelve las filas escritas. */
export async function saveBalanceSnapshots(
  db: ScriptDb,
  userId: string,
  provider: ProviderId,
  rows: readonly PlannedSnapshot[],
): Promise<number> {
  if (rows.length === 0) return 0;
  // balance_minor como string: un bigint no pasa por JSON.stringify ni debe perder precisión.
  const json = JSON.stringify(
    rows.map((r) => ({ account_id: r.accountId, as_of: r.asOf, balance_minor: String(r.balanceMinor) })),
  );
  const res = await db.execute<{ id: string }>(sql`
    insert into account_balance_snapshots (user_id, account_id, as_of, balance_minor, source)
    select ${userId}::uuid, a.id, x.as_of, x.balance_minor, ${bankSyncSource(provider)}::text
    from jsonb_to_recordset(${json}::jsonb) as x(account_id uuid, as_of date, balance_minor bigint)
    join accounts a on a.id = x.account_id and a.user_id = ${userId}::uuid
    on conflict (account_id, as_of, source) do update
      set balance_minor = excluded.balance_minor, created_at = now()
    returning id`);
  return res.length;
}

/** Saldo de la app por cuenta a una fecha: initial + Σ movimientos + Σ ajustes de valorización (occurred_at <= as_of). Clave: accountId. */
export async function appBalancesAt(
  db: ScriptDb,
  userId: string,
  rows: readonly { accountId: string; asOf: string }[],
): Promise<Map<string, bigint>> {
  const out = new Map<string, bigint>();
  if (rows.length === 0) return out;
  const json = JSON.stringify(rows.map((r) => ({ account_id: r.accountId, as_of: r.asOf })));
  const res = await db.execute<{ account_id: string; app: string }>(sql`
    select x.account_id, (a.initial_balance_minor + coalesce((
      select sum(case when t.type = 'income' then t.amount_minor
                      when t.type = 'expense' then -t.amount_minor
                      when t.type = 'transfer' and t.transfer_direction = 'in' then t.amount_minor
                      when t.type = 'transfer' and t.transfer_direction = 'out' then -t.amount_minor
                      else 0 end)
      from transactions t
      where t.user_id = ${userId}::uuid and t.account_id = a.id and t.occurred_at <= x.as_of
        and t.duplicate_of is null), 0)
      + coalesce((select sum(v.amount_minor) from account_valuations v
      where v.user_id = ${userId}::uuid and v.account_id = a.id and v.occurred_at <= x.as_of), 0))::text as app
    from jsonb_to_recordset(${json}::jsonb) as x(account_id uuid, as_of date)
    join accounts a on a.id = x.account_id and a.user_id = ${userId}::uuid`);
  for (const r of res) out.set(String(r.account_id), BigInt(String(r.app)));
  return out;
}

/** Guarda los saldos y los compara con el de la app (después de commitPlan, que ya escribió). */
export async function persistAndCompareBalances(
  db: ScriptDb,
  userId: string,
  provider: ProviderId,
  rows: readonly PlannedSnapshot[],
): Promise<ComparedSnapshot[]> {
  if (rows.length === 0) return [];
  await saveBalanceSnapshots(db, userId, provider, rows);
  const app = await appBalancesAt(db, userId, rows);
  const out: ComparedSnapshot[] = [];
  for (const r of rows) {
    const appMinor = app.get(r.accountId);
    if (appMinor === undefined) continue;
    out.push({ ...r, appMinor, diffMinor: appMinor - r.balanceMinor });
  }
  return out;
}
