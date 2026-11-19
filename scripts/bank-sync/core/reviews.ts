// #115: persiste en `sync_reviews` los movimientos que el plan dejó en `review` y autoresuelve los que ya
// se escribieron o enlazaron. Solo con --commit, en su propia transacción (tras `commitPlan`).
// El `userId` sale de --email; toda sentencia filtra por user_id y usa parámetros (sin interpolación).
import { sql, type SQL } from "drizzle-orm";
import {
  autoResolutionsFromPlan,
  reviewRowsFromPlan,
  type ReviewRowInput,
} from "../../../src/lib/sync-reviews.ts";
import type { ScriptDb } from "./db.ts";
import type { SyncPlan } from "./engine.ts";
import type { ProviderId } from "./provider.ts";

export type PersistReviewsResult = {
  upserted: number;
  resolvedCreated: number;
  resolvedLinked: number;
  open: number;
};

/** Upsert del lote como un único parámetro JSON (`::jsonb` sobre texto, sin doble codificación). */
export function upsertReviewsSql(userId: string, provider: ProviderId, rows: ReviewRowInput[]): SQL {
  const json = JSON.stringify(
    rows.map((r) => ({
      account_id: r.accountId,
      external_id: r.externalId,
      occurred_at: r.occurredAt,
      amount_minor: r.amountMinor,
      currency: r.currency,
      description: r.description,
      entry_type: r.entryType,
      direction: r.direction,
      reason_code: r.reasonCode,
      reason_text: r.reasonText,
      candidate_ids: r.candidateIds,
    })),
  );
  return sql`
    insert into sync_reviews as r (user_id, account_id, provider, external_id, occurred_at, amount_minor, currency,
      description, entry_type, direction, reason_code, reason_text, candidate_ids, first_seen_at, last_seen_at)
    select ${userId}::uuid, x.account_id, ${provider}::text, x.external_id, x.occurred_at, x.amount_minor, x.currency,
           x.description, x.entry_type, x.direction, x.reason_code, x.reason_text, x.candidate_ids, now(), now()
    from jsonb_to_recordset(${json}::jsonb) as x(account_id uuid, external_id text, occurred_at date,
      amount_minor bigint, currency text, description text, entry_type text, direction text,
      reason_code text, reason_text text, candidate_ids jsonb)
    join accounts a on a.id = x.account_id and a.user_id = ${userId}::uuid
    on conflict (user_id, account_id, external_id) do update set
      provider = excluded.provider, occurred_at = excluded.occurred_at, amount_minor = excluded.amount_minor,
      currency = excluded.currency, description = excluded.description, entry_type = excluded.entry_type,
      direction = excluded.direction, reason_code = excluded.reason_code, reason_text = excluded.reason_text,
      candidate_ids = excluded.candidate_ids, last_seen_at = excluded.last_seen_at,
      resolved_at = case when r.resolution = 'dismissed' then r.resolved_at else null end,
      resolution_note = case when r.resolution = 'dismissed' then r.resolution_note else null end,
      resolution = case when r.resolution = 'dismissed' then r.resolution else null end,
      updated_at = now()
    returning r.id`;
}

/** `keys` son `${accountId}|${externalId}`; se parten por el PRIMER `|` (el uuid no lo contiene). */
export function resolveReviewsSql(
  userId: string,
  resolution: "created" | "linked",
  keys: string[],
): SQL {
  const json = JSON.stringify(
    keys.map((k) => {
      const i = k.indexOf("|");
      return { account_id: k.slice(0, i), external_id: k.slice(i + 1) };
    }),
  );
  return sql`
    update sync_reviews r set resolved_at = now(), resolution = ${resolution}::text, updated_at = now()
    from jsonb_to_recordset(${json}::jsonb) as k(account_id uuid, external_id text)
    where r.user_id = ${userId}::uuid and r.resolved_at is null
      and r.account_id = k.account_id and r.external_id = k.external_id
    returning r.id`;
}

export function openReviewsCountSql(userId: string): SQL {
  return sql`select count(*)::int as n from sync_reviews where user_id = ${userId}::uuid and resolved_at is null`;
}

export async function persistReviews(
  db: ScriptDb,
  userId: string,
  provider: ProviderId,
  plan: SyncPlan,
): Promise<PersistReviewsResult> {
  const rows = reviewRowsFromPlan(plan);
  const { created, linked } = autoResolutionsFromPlan(plan);
  return db.transaction(async (tx) => {
    const up = rows.length > 0 ? await tx.execute(upsertReviewsSql(userId, provider, rows)) : [];
    const rc =
      created.length > 0 ? await tx.execute(resolveReviewsSql(userId, "created", created)) : [];
    const rl =
      linked.length > 0 ? await tx.execute(resolveReviewsSql(userId, "linked", linked)) : [];
    const [c] = await tx.execute<{ n: number }>(openReviewsCountSql(userId));
    return {
      upserted: up.length,
      resolvedCreated: rc.length,
      resolvedLinked: rl.length,
      open: Number(c?.n ?? 0),
    };
  });
}

/** Nunca lanza: si falla, avisa y la corrida siguiente vuelve a intentarlo. */
export async function persistReviewsSafely(
  db: ScriptDb,
  userId: string,
  provider: ProviderId,
  plan: SyncPlan,
  warn: (msg: string) => void,
): Promise<PersistReviewsResult | null> {
  try {
    return await persistReviews(db, userId, provider, plan);
  } catch (e) {
    const cause = (e as { cause?: unknown }).cause;
    const message =
      cause instanceof Error ? cause.message : e instanceof Error ? e.message : String(e);
    warn(
      `No se pudieron guardar los movimientos por revisar en la app (se reintenta en la próxima corrida): ${message}`,
    );
    return null;
  }
}
