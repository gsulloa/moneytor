// Clasificación de actividades de wise.com en movimientos por cuenta (balances, jars y destinatarios). Puro.
import { APP_TIME_ZONE } from "../../../../src/lib/periods.ts";
import type { DateRange, ExternalAccount, ExternalMovement, ProviderNote } from "../../core/provider.ts";
import { normalizeDescription } from "../../core/text.ts";
import { wiseDate } from "./parse.ts";
import {
  extractDepositBalanceId,
  extractFunding,
  extractPaidAndFee,
  extractRecipient,
  extractTransferAmounts,
  hasDetailData,
  recipientOwnership,
} from "./web-details.ts";
import type { DetailBundle, MoneyValue, Ownership, RecipientInfo } from "./web-details.ts";
import {
  accrualDirection,
  activityFields,
  activitySummary,
  activityDirection,
  activityExternalId,
  activityStatus,
  amountText,
  counterpartyName,
  describeActivity,
  formatWiseAmount,
  isBalanceDeposit,
  isAccrualCharge,
  isConversion,
  isInterbalance,
  isOutgoingTransfer,
  namedJar,
  namesWiseAssets,
  normText,
  parseWiseAmount,
  titleTarget,
} from "./web-parse.ts";
import type { WalletAccount, WiseActivity, WiseAmount } from "./web-parse.ts";

export type WebItem = { ref: string; movement: ExternalMovement };
export type ClassifyCtx = {
  range: DateRange;
  timeZone: string;
  accounts: readonly WalletAccount[];
  detail: DetailBundle | null;
  /** Nombres del titular (perfil de wise.com) para decidir si un destinatario es propio. */
  holderNames?: readonly string[];
  /** Destinatarios propios conocidos en esta corrida (leídos del detalle de otras actividades). */
  knownRecipients?: readonly ExternalAccount[];
  /** Clave `activityExternalId` → jar en cuya lista de actividades aparece (#24). */
  jarOf?: ReadonlyMap<string, WalletAccount>;
};
export type SkipReason =
  | "cancelled"
  | "zero"
  | "out_of_range"
  | "no_amount"
  | "no_date"
  | "no_direction"
  | "no_account"
  | "bridge_no_recipient"
  | "bridge_third_party"
  | "ambiguous_source"
  | "no_detail";
export type Classified =
  | { kind: "skip"; reason: SkipReason; currency?: string }
  | {
      kind: "legs";
      legs: WebItem[];
      recipient: ExternalAccount | null;
      fundingVia?: "detalle" | "moneda" | "preferido" | "respaldo";
      funding?: "balance" | "external";
      noDetail?: boolean;
      badSecondary?: boolean;
      ownership?: Ownership;
      /** Motivo cuando la pata va a revisión (sin detalle y sin destinatario deducible). */
      review?: string;
      /** Nombre del destinatario deducido por heurística (sin detalle). */
      heuristic?: string;
      /** Aviso de movimiento interno o del saldo remunerado (#19): va a notes y a su contador. */
      flag?: { kind: "jar_deduced" | "interbalance_review" | "accrual_review" | "assets_to_jar"; reason: string };
    };

const ZERO = BigInt(0);

export function recipientRef(last4: string, currency: string): string {
  return `wise:recipient:${last4}:${currency}`;
}

/** counterAmount para el movimiento de una pata en `legCurrency`, si el otro monto es de otra moneda. */
const counterOf = (v: MoneyValue | null, legCurrency: string) =>
  v && v.currency !== legCurrency && v.minor > ZERO
    ? { counterAmount: { amountMinor: v.minor, currency: v.currency } }
    : {};

/** Cuenta externa del destinatario a partir de lo leído del detalle. */
export function recipientAccountOf(rinfo: RecipientInfo, currency: string): ExternalAccount {
  return {
    ref: recipientRef(rinfo.last4, currency),
    name: `${rinfo.bankName ?? "Destinatario"} ··${rinfo.last4}`,
    kind: "checking",
    currency,
  };
}

function isCard(a: WiseActivity): boolean {
  return a.resource?.type === "CARD_TRANSACTION" || a.type === "CARD_TRANSACTION";
}

export function classifyActivity(a: WiseActivity, ctx: ClassifyCtx): Classified {
  const accounts = ctx.accounts;
  const standardOf = (cur: string) =>
    accounts.find((x) => x.balanceType === "STANDARD" && x.currency === cur);
  const hasBalance = (cur: string) => !!standardOf(cur);

  const detail = ctx.detail && hasDetailData(ctx.detail) ? ctx.detail : null;

  // Preludio
  const st = activityStatus(a.status);
  if (st === "cancelled") return { kind: "skip", reason: "cancelled" };
  const status: "posted" | "pending" = st === "posted" ? "posted" : "pending";
  if (!a.primaryAmount) return { kind: "skip", reason: "no_amount" };
  const primary = parseWiseAmount(a.primaryAmount);
  if (primary.minor === ZERO) return { kind: "skip", reason: "zero" };
  const iso = a.finishedOn ?? a.visibleOn;
  if (!iso) return { kind: "skip", reason: "no_date" };
  const date = wiseDate(iso, ctx.timeZone);
  if (date < ctx.range.from || date > ctx.range.to) return { kind: "skip", reason: "out_of_range" };
  let secondary: WiseAmount | null = null;
  let badSecondary = false;
  if (a.secondaryAmount) {
    try {
      secondary = parseWiseAmount(a.secondaryAmount);
    } catch {
      badSecondary = true;
    }
  }
  const baseId = activityExternalId(a);
  const listJar = ctx.jarOf?.get(baseId) ?? null;
  const sourceOf = (cur: string) => (listJar && listJar.currency === cur ? listJar : standardOf(cur));
  const name = counterpartyName(a);
  const mk = (
    ref: string,
    m: Omit<ExternalMovement, "date" | "status" | "raw">,
  ): WebItem => ({ ref, movement: { ...m, date, status, raw: a } });
  const legs = (
    items: WebItem[],
    extra: Partial<Extract<Classified, { kind: "legs" }>> = {},
  ): Classified => ({
    kind: "legs",
    legs: items,
    recipient: null,
    ...(badSecondary ? { badSecondary: true } : {}),
    ...extra,
  });

  const jarsIn = (cur: string) =>
    accounts.filter((x) => x.balanceType === "SAVINGS" && x.currency === cur);

  // A0. Cargo o abono del saldo remunerado (#19)
  if (isAccrualCharge(a)) {
    const cur = primary.currency;
    const jarsInCur = jarsIn(cur);
    const found = namedJar(a, accounts);
    const tt = titleTarget(a);
    const namesMain = normText(tt.name) === normText(cur);
    // «Wise Assets» es el emisor del saldo remunerado, no un jar: va al jar de la moneda si es único.
    const assets = !(found && found.jar.currency === cur) && namesWiseAssets(a);
    const assetsJar = assets && jarsInCur.length === 1 ? jarsInCur[0] : null;
    const nj = found && found.jar.currency === cur ? found : null;
    const acc = nj ? nj.jar : (assetsJar ?? standardOf(cur));
    if (!acc) return { kind: "skip", reason: "no_account", currency: cur };
    // Un título que nombra algo distinto de la moneda sin calzar con un jar conocido
    // puede ser un jar que aún no conocemos: no se importa sin revisión.
    const namesOther = tt.name !== "" && !namesMain && !nj && !assets;
    const accountSure =
      !!nj || !!assetsJar || namesMain || (jarsInCur.length === 0 && !namesOther && !assets);
    const dir = accrualDirection(a, primary.sign);
    const direction = dir ?? "out";
    const motivos: string[] = [];
    if (!dir) motivos.push("no se pudo saber si es un cobro o un abono (se propone como gasto)");
    if (assets && !assetsJar) {
      motivos.push(
        `el título nombra al emisor del saldo remunerado (Wise Assets), no un jar, y ${jarsInCur.length === 0 ? `no hay un jar conocido en ${cur}` : `hay varios jars en ${cur}`} (se propone el saldo principal)`,
      );
    } else if (namesOther) {
      motivos.push(
        `no se pudo saber si fue en un jar o en el saldo principal ${cur}: el título nombra «${tt.name}», que no calza con ningún jar conocido (se propone el saldo principal)`,
      );
    } else if (!accountSure) {
      motivos.push(
        `no se pudo saber si fue en un jar o en el saldo principal ${cur} (se propone el saldo principal)`,
      );
    }
    const reason =
      motivos.length > 0
        ? `Cargo del saldo remunerado de Wise (${a.resource?.type ?? a.type ?? "?"}) de ${amountText(a.primaryAmount)}: ${motivos.join("; ")}; revísalo en wise.com`
        : null;
    const description = normalizeDescription(
      `${direction === "in" ? "INTERESES" : "COMISION"} SALDO REMUNERADO${acc.jarName ? ` ${acc.jarName}` : ""}`,
    );
    return legs(
      [
        mk(acc.ref, {
          externalId: baseId,
          amountMinor: primary.minor,
          direction,
          description,
          ...(reason ? { reviewReason: reason } : {}),
        }),
      ],
      reason
        ? { flag: { kind: "accrual_review", reason } }
        : assetsJar
          ? {
              flag: {
                kind: "assets_to_jar",
                reason: `comisión/intereses del saldo remunerado (Wise Assets) asignado a tu jar en ${cur}`,
              },
            }
          : {},
    );
  }

  // A. Carga
  if (isBalanceDeposit(a)) {
    const balanceId = detail ? extractDepositBalanceId(detail) : null;
    const byId = balanceId ? accounts.find((x) => x.balanceId === balanceId) : undefined;
    const target =
      byId ??
      (listJar && (listJar.currency === primary.currency || secondary?.currency === listJar.currency)
        ? listJar
        : undefined) ??
      namedJar(a, accounts)?.jar ??
      standardOf(primary.currency);
    if (!target) return { kind: "skip", reason: "no_account", currency: primary.currency };
    let amountMinor: bigint;
    let other: string | null = null;
    let counter: MoneyValue | null = null;
    if (target.currency === primary.currency) {
      amountMinor = primary.minor;
      if (secondary && secondary.currency !== primary.currency && a.secondaryAmount) {
        other = amountText(a.secondaryAmount);
        counter = { minor: secondary.minor, currency: secondary.currency };
      }
    } else if (secondary && secondary.currency === target.currency) {
      amountMinor = secondary.minor;
      other = amountText(a.primaryAmount);
      counter = { minor: primary.minor, currency: primary.currency };
    } else {
      return { kind: "skip", reason: "no_account", currency: primary.currency };
    }
    if (detail) {
      const { paid } = extractPaidAndFee(detail);
      const src = paid ?? extractTransferAmounts(detail).source;
      if (src && src.currency !== target.currency) {
        counter = src; // el detalle manda (monto pagado si existe)
        if (paid) other = formatWiseAmount(paid);
      }
    }
    const jar = target.balanceType === "SAVINGS" ? target : null;
    const description = normalizeDescription(
      `CARGA DE SALDO WISE${jar?.jarName ? ` A ${jar.jarName}` : ""}${other ? ` - ${other}` : ""}`,
    );
    return legs(
      [
        mk(target.ref, {
          externalId: baseId,
          amountMinor,
          direction: "in",
          description,
          ...counterOf(counter, target.currency),
        }),
      ],
    );
  }

  // B0. Movimiento interno saldo principal ↔ jar en la misma moneda (#19)
  if (isInterbalance(a) && !(secondary && secondary.currency !== primary.currency)) {
    const cur = primary.currency;
    const main = standardOf(cur);
    const jarsInCur = jarsIn(cur);
    const tt = titleTarget(a);
    const found = namedJar(a, accounts);
    let res: { jar: WalletAccount; from: boolean; deduced: boolean } | null = null;
    if (found && found.jar.currency === cur) {
      res = { jar: found.jar, from: found.from, deduced: false };
    } else if (tt.dir && normText(tt.name) === normText(cur) && jarsInCur.length === 1) {
      res = { jar: jarsInCur[0], from: tt.dir === "to", deduced: false };
    } else if (tt.dir && jarsInCur.length === 1) {
      res = { jar: jarsInCur[0], from: tt.dir === "from", deduced: true };
    }
    if (res) {
      const { jar, from, deduced } = res;
      const description = normalizeDescription(
        `MOVIMIENTO WISE ${from ? "DESDE" : "A"} ${jar.jarName ?? jar.name}`,
      );
      const extra: Partial<Extract<Classified, { kind: "legs" }>> = deduced
        ? {
            flag: {
              kind: "jar_deduced",
              reason: `movimiento interno sin jar reconocible en el título; se asignó a «${jar.name}», tu único jar en ${cur} (verifícalo)`,
            },
          }
        : {};
      if (!main) {
        return legs(
          [
            mk(jar.ref, {
              externalId: baseId,
              amountMinor: primary.minor,
              direction: from ? "out" : "in",
              description,
            }),
          ],
          extra,
        );
      }
      const origin = from ? jar : main;
      const dest = from ? main : jar;
      return legs(
        [
          mk(origin.ref, {
            externalId: baseId,
            amountMinor: primary.minor,
            direction: "out",
            description,
          }),
          mk(dest.ref, {
            externalId: baseId,
            amountMinor: primary.minor,
            direction: "in",
            description,
          }),
        ],
        extra,
      );
    }
    if (!main) return { kind: "skip", reason: "no_account", currency: cur };
    const why =
      jarsInCur.length === 0
        ? "no hay jars conocidos en esa moneda; enlázalo con --link"
        : jarsInCur.length > 1
          ? "hay varios jars en esa moneda"
          : "el título no indica la dirección";
    const reason = `Movimiento interno de Wise (BALANCE_TRANSACTION) de ${amountText(a.primaryAmount)} entre tu saldo ${cur} y un jar que no se pudo identificar (${why}); regístralo como transferencia desde Por revisar`;
    return legs(
      [
        mk(main.ref, {
          externalId: baseId,
          amountMinor: primary.minor,
          direction: tt.dir === "from" ? "in" : "out",
          description: normalizeDescription(`MOVIMIENTO WISE ENTRE BALANCES ${cur}`),
          reviewReason: reason,
        }),
      ],
      { flag: { kind: "interbalance_review", reason } },
    );
  }

  // B. Movimiento entre balances propios
  const nj = namedJar(a, accounts);
  if (isConversion(a) || isInterbalance(a) || (nj !== null && !isCard(a))) {
    const P = primary.currency;
    const S = secondary && secondary.currency !== P ? secondary.currency : P;
    const origin = nj?.from ? nj.jar : standardOf(P);
    const dest = nj?.from
      ? standardOf(S)
      : nj && nj.jar.currency === S
        ? nj.jar
        : standardOf(S);
    if (!origin) return { kind: "skip", reason: "no_account", currency: P };
    let description: string;
    if (isConversion(a) && S !== P) description = describeActivity(a, "out", primary, secondary);
    else if (nj) {
      description = `MOVIMIENTO WISE ${nj.from ? "DESDE" : "A"} ${nj.jar.jarName ?? ""}`;
    } else description = describeActivity(a, "out", primary, secondary);
    description = normalizeDescription(description);
    const out: WebItem[] = [
      mk(origin.ref, { externalId: baseId, amountMinor: primary.minor, direction: "out", description }),
    ];
    if (dest && dest.ref !== origin.ref) {
      const inMinor = S !== P && secondary ? secondary.minor : primary.minor;
      out.push(mk(dest.ref, { externalId: baseId, amountMinor: inMinor, direction: "in", description }));
    }
    return legs(out);
  }

  // C. Dirección
  const direction = activityDirection(a, primary.sign);
  if (!direction) return { kind: "skip", reason: "no_direction" };

  // D. Tarjeta
  if (isCard(a)) {
    const acc = sourceOf(primary.currency);
    if (!acc) return { kind: "skip", reason: "no_account", currency: primary.currency };
    const movement: Omit<ExternalMovement, "date" | "status" | "raw"> = {
      externalId: baseId,
      amountMinor: primary.minor,
      direction,
      description: describeActivity(a, direction, primary, secondary),
      ...(name ? { counterparty: { name } } : {}),
    };
    return legs([mk(acc.ref, movement)]);
  }

  // E. Envío saliente
  if (isOutgoingTransfer(a)) {
    if (detail === null && secondary && secondary.currency !== primary.currency && a.secondaryAmount) {
      const sec = secondary;
      const known = (ctx.knownRecipients ?? []).filter((r) => r.currency === primary.currency);
      if (!hasBalance(sec.currency) && known.length === 1) {
        const rec = known[0];
        const leg = mk(rec.ref, {
          externalId: `${baseId}:target`,
          amountMinor: primary.minor,
          direction: "in",
          description: normalizeDescription(
            `TRANSFERENCIA WISE - ${formatWiseAmount({ minor: sec.minor, currency: sec.currency })}`,
          ),
          ...counterOf({ minor: sec.minor, currency: sec.currency }, primary.currency),
        });
        return legs([leg], {
          recipient: rec,
          funding: "external",
          fundingVia: "moneda",
          noDetail: true,
          heuristic: rec.name,
        });
      }
      const acc = sourceOf(primary.currency) ?? standardOf(sec.currency);
      if (!acc) return { kind: "skip", reason: "no_detail" };
      const amountMinor = acc.currency === primary.currency ? primary.minor : sec.minor;
      const reason = `Sin detalle de Wise: envío de ${amountText(a.secondaryAmount)} → ${amountText(a.primaryAmount)} sin destinatario identificable; revísalo en wise.com y vuelve a correr`;
      return legs(
        [
          mk(acc.ref, {
            externalId: baseId,
            amountMinor,
            direction: "out",
            description: describeActivity(a, "out", primary, secondary),
            reviewReason: reason,
          }),
        ],
        { noDetail: true, review: reason },
      );
    }
    const found = detail ? extractTransferAmounts(detail) : { source: null, target: null };
    let source: MoneyValue;
    let target: MoneyValue;
    if (found.source && found.target) {
      source = found.source;
      target = found.target;
    } else {
      const pri: MoneyValue = { minor: primary.minor, currency: primary.currency };
      if (secondary && secondary.currency !== primary.currency) {
        const sec: MoneyValue = { minor: secondary.minor, currency: secondary.currency };
        const hasP = hasBalance(pri.currency);
        const hasS = hasBalance(sec.currency);
        if (hasP && !hasS) [source, target] = [sec, pri];
        else if (!hasP && hasS) [source, target] = [pri, sec];
        else if (hasP && hasS) [source, target] = [pri, sec];
        else [source, target] = [sec, pri];
      } else {
        source = pri;
        target = pri;
      }
    }
    const noDetail = detail === null;

    const f = detail ? extractFunding(detail) : { explicit: null, preferred: null };
    let funding: "balance" | "external";
    let fundingVia: "detalle" | "moneda" | "preferido" | "respaldo";
    if (f.explicit) {
      funding = f.explicit;
      fundingVia = "detalle";
    } else if (!hasBalance(source.currency)) {
      funding = "external";
      fundingVia = "moneda";
    } else if (f.preferred) {
      funding = f.preferred;
      fundingVia = "preferido";
    } else {
      funding = "balance";
      fundingVia = "respaldo";
    }

    const rinfo = detail ? extractRecipient(detail) : null;
    const rcur = rinfo?.currency ?? target.currency;
    const ownership: Ownership | null = rinfo
      ? recipientOwnership(rinfo, ctx.holderNames ?? [])
      : null;
    const recipient: ExternalAccount | null =
      rinfo && ownership !== "third_party" && rcur === target.currency
        ? recipientAccountOf(rinfo, rcur)
        : null;
    const pf = detail ? extractPaidAndFee(detail) : { paid: null, fee: null };
    const cross = source.currency !== target.currency;
    const listPaid: MoneyValue | null =
      secondary && secondary.currency === source.currency
        ? { minor: secondary.minor, currency: secondary.currency }
        : null;
    const paidSource: MoneyValue = cross
      ? ((pf.paid && pf.paid.currency === source.currency ? pf.paid : null) ?? listPaid ?? source)
      : source;
    const feeTxt =
      cross && pf.fee && pf.fee.currency === paidSource.currency
        ? ` - COMISION WISE ${formatWiseAmount(pf.fee)}`
        : "";
    const common = {
      recipient,
      fundingVia,
      funding,
      noDetail,
      ...(ownership ? { ownership } : {}),
    } as const;

    const recipientLeg = (): WebItem | null =>
      recipient
        ? mk(recipient.ref, {
            externalId: `${baseId}:target`,
            amountMinor: target.minor,
            direction: "in",
            description: normalizeDescription(
              `TRANSFERENCIA WISE${cross ? ` - ${formatWiseAmount(paidSource)}${feeTxt}` : ""}`,
            ),
            ...counterOf(paidSource, target.currency),
          })
        : null;

    if (funding === "external") {
      const leg = recipientLeg();
      if (!leg) {
        return {
          kind: "skip",
          reason: ownership === "third_party" ? "bridge_third_party" : "bridge_no_recipient",
        };
      }
      return legs([leg], common);
    }

    const src = sourceOf(source.currency);
    if (!src) return { kind: "skip", reason: "no_account", currency: source.currency };
    const fee =
      recipient && source.currency === target.currency && source.minor > target.minor
        ? source.minor - target.minor
        : ZERO;
    const counterparty: { name?: string; accountRef?: string } = {};
    if (name) counterparty.name = name;
    if (recipient) counterparty.accountRef = recipient.ref;
    const outLegs: WebItem[] = [
      mk(src.ref, {
        externalId: baseId,
        amountMinor: fee > ZERO ? target.minor : cross ? paidSource.minor : source.minor,
        direction: "out",
        description: describeActivity(a, "out", primary, secondary),
        ...(Object.keys(counterparty).length > 0 ? { counterparty } : {}),
        ...(recipient ? counterOf(target, source.currency) : {}),
      }),
    ];
    if (fee > ZERO) {
      outLegs.push(
        mk(src.ref, {
          externalId: `${baseId}:fee`,
          amountMinor: fee,
          direction: "out",
          description: "COMISION WISE TRANSFERENCIA",
        }),
      );
    }
    const inLeg = recipientLeg();
    if (inLeg) outLegs.push(inLeg);
    return legs(outLegs, common);
  }

  // F. Resto
  const acc = sourceOf(primary.currency);
  if (!acc) return { kind: "skip", reason: "no_account", currency: primary.currency };
  const movement: Omit<ExternalMovement, "date" | "status" | "raw"> = {
    externalId: baseId,
    amountMinor: primary.minor,
    direction,
    description: describeActivity(a, direction, primary, secondary),
    ...(name ? { counterparty: { name } } : {}),
  };
  return legs([mk(acc.ref, movement)]);
}

const SKIP_REASON_TEXT: Record<
  Exclude<SkipReason, "cancelled" | "out_of_range" | "no_account">,
  string
> = {
  zero: "monto cero",
  no_amount: "sin monto",
  no_date: "sin fecha",
  no_direction: "dirección no reconocible",
  bridge_no_recipient: "envío puente sin datos del destinatario",
  bridge_third_party: "envío puente a un tercero (el gasto queda en tu banco de origen)",
  ambiguous_source: "origen ambiguo",
  no_detail: "sin detalle de Wise y sin balance Wise donde dejarlo en revisión",
};

export function normalizeActivities(
  activities: WiseActivity[],
  opts: {
    range: DateRange;
    accounts: readonly WalletAccount[];
    details: ReadonlyMap<string, DetailBundle>;
    timeZone?: string;
    holderNames?: readonly string[];
    jarOf?: ReadonlyMap<string, WalletAccount>;
  },
): {
  items: WebItem[];
  recipients: ExternalAccount[];
  warnings: string[];
  stats: { bridge: number; balance: number };
  notes: ProviderNote[];
} {
  const items: WebItem[] = [];
  const seen = new Set<string>();
  const recipients = new Map<string, ExternalAccount>();
  const c = {
    unknownStatus: 0,
    noAmount: 0,
    noDate: 0,
    noDirection: 0,
    badSecondary: 0,
    bridgeNoRecipient: 0,
    bridgeThirdParty: 0,
    noDetail: 0,
    review: 0,
    heuristic: 0,
    jarDeduced: 0,
    interbalanceReview: 0,
    accrualReview: 0,
    bridge: 0,
    balance: 0,
  };
  const noAccount = new Map<string, number>();
  const noDirectionTypes = new Map<string, number>();
  const unknownOwner = new Set<string>();
  const notes: ProviderNote[] = [];
  const timeZone = opts.timeZone ?? APP_TIME_ZONE;
  const holderNames = opts.holderNames ?? [];
  const noteDate = (a: WiseActivity): string | null => {
    const iso = a.finishedOn ?? a.visibleOn;
    if (!iso) return null;
    try {
      return wiseDate(iso, timeZone);
    } catch {
      return null;
    }
  };

  // Pasada 1: destinatarios propios conocidos (para deducir los envíos sin detalle).
  const known = new Map<string, ExternalAccount>();
  for (const a of activities) {
    if (!a.resource) continue;
    const d = opts.details.get(String(a.resource.id));
    if (!d || !hasDetailData(d) || !isOutgoingTransfer(a)) continue;
    const rinfo = extractRecipient(d);
    if (rinfo && rinfo.currency && recipientOwnership(rinfo, holderNames) === "own") {
      const rec = recipientAccountOf(rinfo, rinfo.currency);
      if (!known.has(rec.ref)) known.set(rec.ref, rec);
    }
  }
  const knownRecipients = [...known.values()];

  for (const a of activities) {
    const detail = a.resource ? (opts.details.get(String(a.resource.id)) ?? null) : null;
    const r = classifyActivity(a, {
      range: opts.range,
      timeZone,
      accounts: opts.accounts,
      detail,
      holderNames,
      knownRecipients,
      jarOf: opts.jarOf,
    });
    if (activityStatus(a.status) === "unknown") c.unknownStatus++;
    if (r.kind === "skip") {
      if (r.reason !== "cancelled" && r.reason !== "out_of_range") {
        notes.push({
          date: noteDate(a),
          summary: activitySummary(a),
          reason:
            r.reason === "no_account"
              ? `no hay balance Wise en ${r.currency ?? "?"}`
              : r.reason === "no_direction"
                ? `dirección no reconocible (${activityFields(a)})`
                : SKIP_REASON_TEXT[r.reason],
        });
      }
      if (r.reason === "no_amount") c.noAmount++;
      else if (r.reason === "no_date") c.noDate++;
      else if (r.reason === "no_direction") {
        c.noDirection++;
        const k = `${a.type ?? "?"}/${a.resource?.type ?? "?"}`;
        noDirectionTypes.set(k, (noDirectionTypes.get(k) ?? 0) + 1);
      }
      else if (r.reason === "bridge_no_recipient") c.bridgeNoRecipient++;
      else if (r.reason === "bridge_third_party") c.bridgeThirdParty++;
      else if (r.reason === "no_account") {
        const cur = r.currency ?? "?";
        noAccount.set(cur, (noAccount.get(cur) ?? 0) + 1);
      }
      continue;
    }
    if (r.badSecondary) c.badSecondary++;
    if (r.noDetail) c.noDetail++;
    // Lo que quedó en revisión ya se muestra en «En revisión»: no se repite en la lista de no importadas.
    if (r.review) c.review++;
    if (r.heuristic) {
      c.heuristic++;
      notes.push({
        date: noteDate(a),
        summary: activitySummary(a),
        reason: `sin detalle de Wise; se asignó a «${r.heuristic}», tu único destinatario propio en esa moneda (verifícalo)`,
      });
    }
    if (r.flag) {
      const inReview = r.flag.kind === "interbalance_review" || r.flag.kind === "accrual_review";
      if (!inReview) {
        notes.push({ date: noteDate(a), summary: activitySummary(a), reason: r.flag.reason });
      }
      if (r.flag.kind === "jar_deduced") c.jarDeduced++;
      else if (r.flag.kind === "interbalance_review") c.interbalanceReview++;
      else if (r.flag.kind === "accrual_review") c.accrualReview++;
    }
    if (r.funding === "external") c.bridge++;
    else if (r.funding === "balance") c.balance++;
    for (const leg of r.legs) {
      const key = `${leg.ref}|${leg.movement.externalId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(leg);
    }
    if (r.recipient && r.ownership === "unknown") unknownOwner.add(r.recipient.ref);
    if (r.recipient && !recipients.has(r.recipient.ref)) recipients.set(r.recipient.ref, r.recipient);
  }

  const warnings: string[] = [];
  if (c.unknownStatus > 0) {
    warnings.push(
      `Wise: ${c.unknownStatus} actividades con estado desconocido se trataron como pendientes.`,
    );
  }
  if (c.noAmount > 0) warnings.push(`Wise: ${c.noAmount} actividades sin monto quedaron fuera.`);
  if (c.noDate > 0) warnings.push(`Wise: ${c.noDate} actividades sin fecha quedaron fuera.`);
  if (c.noDirection > 0) {
    warnings.push(
      `Wise: ${c.noDirection} actividades sin dirección reconocible quedaron fuera (${[...noDirectionTypes].map(([k, v]) => `${k} ×${v}`).join(", ")}). El detalle de cada una está en el listado al final; corre con --capture y comparte solo la estructura.`,
    );
  }
  if (c.jarDeduced > 0) {
    warnings.push(
      `Wise: ${c.jarDeduced} movimientos internos se asignaron a tu único jar en esa moneda por deducción (verifícalos).`,
    );
  }
  if (c.interbalanceReview > 0) {
    warnings.push(
      `Wise: ${c.interbalanceReview} movimientos internos entre balances quedaron en revisión porque no se identificó el jar.`,
    );
  }
  if (c.accrualReview > 0) {
    warnings.push(`Wise: ${c.accrualReview} cargos o abonos del saldo remunerado quedaron en revisión.`);
  }
  if (c.badSecondary > 0) {
    warnings.push(`Wise: ${c.badSecondary} montos secundarios ilegibles se ignoraron.`);
  }
  for (const [cur, n] of noAccount) {
    warnings.push(
      `Wise: ${n} movimientos en ${cur} quedaron fuera porque no hay balance en esa moneda.`,
    );
  }
  if (c.bridgeNoRecipient > 0) {
    warnings.push(
      `Wise: ${c.bridgeNoRecipient} envíos pagados desde tu banco (puente) quedaron fuera porque no se pudieron leer los datos del destinatario. Corre con --headful --capture .bank-sync/captures y comparte la captura.`,
    );
  }
  if (c.bridgeThirdParty > 0) {
    warnings.push(
      `Wise: ${c.bridgeThirdParty} envíos puente a terceros no se importan desde Wise (el gasto queda en tu banco de origen).`,
    );
  }
  if (unknownOwner.size > 0) {
    warnings.push(
      `Wise: no se pudo confirmar si ${unknownOwner.size} destinatarios son tuyos (Wise no indicó ownedByCustomer y no se leyó tu nombre); se ofrecen en --link: enlaza solo tus cuentas propias.`,
    );
  }
  if (c.noDetail > 0) {
    warnings.push(
      `Wise: ${c.noDetail} envíos se clasificaron sin la página de detalle (origen y destino deducidos de los montos).`,
    );
  }

  if (c.review > 0) warnings.push(`Wise: ${c.review} envíos sin detalle quedaron en revisión.`);
  if (c.heuristic > 0) {
    warnings.push(
      `Wise: ${c.heuristic} envíos sin detalle se asignaron a tu destinatario propio por deducción (verifícalos).`,
    );
  }

  return {
    items,
    recipients: [...recipients.values()].sort((x, y) => (x.ref < y.ref ? -1 : x.ref > y.ref ? 1 : 0)),
    warnings,
    stats: { bridge: c.bridge, balance: c.balance },
    notes,
  };
}
