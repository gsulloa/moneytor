// Clasificación de actividades de wise.com en movimientos por cuenta (balances, jars y destinatarios). Puro.
import { APP_TIME_ZONE } from "../../../../src/lib/periods.ts";
import type { DateRange, ExternalAccount, ExternalMovement } from "../../core/provider.ts";
import { normalizeDescription } from "../../core/text.ts";
import { wiseDate } from "./parse.ts";
import {
  extractDepositBalanceId,
  extractFunding,
  extractRecipient,
  extractTransferAmounts,
  recipientOwnership,
} from "./web-details.ts";
import type { DetailBundle, MoneyValue, Ownership } from "./web-details.ts";
import {
  activityDirection,
  activityExternalId,
  activityStatus,
  amountText,
  counterpartyName,
  describeActivity,
  formatWiseAmount,
  isBalanceDeposit,
  isConversion,
  isOutgoingTransfer,
  namedJar,
  parseWiseAmount,
  stripTags,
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
  | "ambiguous_source";
export type Classified =
  | { kind: "skip"; reason: SkipReason; currency?: string; pii?: string[] }
  | {
      kind: "legs";
      legs: WebItem[];
      recipient: ExternalAccount | null;
      pii: string[];
      fundingVia?: "detalle" | "moneda" | "preferido" | "respaldo";
      funding?: "balance" | "external";
      noDetail?: boolean;
      badSecondary?: boolean;
      ownership?: Ownership;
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

function isCard(a: WiseActivity): boolean {
  return a.resource?.type === "CARD_TRANSACTION" || a.type === "CARD_TRANSACTION";
}

function piiList(...values: (string | null | undefined)[]): string[] {
  return values.filter((v): v is string => !!v && v.length >= 4);
}

export function classifyActivity(a: WiseActivity, ctx: ClassifyCtx): Classified {
  const accounts = ctx.accounts;
  const standardOf = (cur: string) =>
    accounts.find((x) => x.balanceType === "STANDARD" && x.currency === cur);
  const hasBalance = (cur: string) => !!standardOf(cur);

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
    pii: [],
    ...(badSecondary ? { badSecondary: true } : {}),
    ...extra,
  });

  // A. Carga
  if (isBalanceDeposit(a)) {
    const detail = ctx.detail;
    const balanceId = detail ? extractDepositBalanceId(detail) : null;
    const byId = balanceId ? accounts.find((x) => x.balanceId === balanceId) : undefined;
    const target = byId ?? namedJar(a, accounts)?.jar ?? standardOf(primary.currency);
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
      const src = extractTransferAmounts(detail).source;
      if (src && src.currency !== target.currency) counter = src; // el detalle manda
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
      { pii: !jar ? piiList(name) : [] },
    );
  }

  // B. Movimiento entre balances propios
  const nj = namedJar(a, accounts);
  if (isConversion(a) || (nj !== null && !isCard(a))) {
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
    const acc = standardOf(primary.currency);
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
    const detail = ctx.detail;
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
        ? {
            ref: recipientRef(rinfo.last4, rcur),
            name: `${rinfo.bankName ?? "Destinatario"} ··${rinfo.last4}`,
            kind: "checking",
            currency: rcur,
          }
        : null;
    const pii = piiList(...(rinfo?.pii ?? []), name, stripTags(a.shortTitle ?? ""));
    const common = {
      recipient,
      pii,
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
              `TRANSFERENCIA WISE${
                source.currency !== target.currency ? ` - ${formatWiseAmount(source)}` : ""
              }`,
            ),
            ...counterOf(source, target.currency),
          })
        : null;

    if (funding === "external") {
      const leg = recipientLeg();
      if (!leg) {
        return {
          kind: "skip",
          reason: ownership === "third_party" ? "bridge_third_party" : "bridge_no_recipient",
          pii,
        };
      }
      return legs([leg], common);
    }

    const src = standardOf(source.currency);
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
        amountMinor: fee > ZERO ? target.minor : source.minor,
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
  const acc = standardOf(primary.currency);
  if (!acc) return { kind: "skip", reason: "no_account", currency: primary.currency };
  const movement: Omit<ExternalMovement, "date" | "status" | "raw"> = {
    externalId: baseId,
    amountMinor: primary.minor,
    direction,
    description: describeActivity(a, direction, primary, secondary),
    ...(name ? { counterparty: { name } } : {}),
  };
  return legs([mk(acc.ref, movement)], {
    pii: a.resource?.type === "TRANSFER" ? piiList(name) : [],
  });
}

export function normalizeActivities(
  activities: WiseActivity[],
  opts: {
    range: DateRange;
    accounts: readonly WalletAccount[];
    details: ReadonlyMap<string, DetailBundle>;
    timeZone?: string;
    holderNames?: readonly string[];
  },
): {
  items: WebItem[];
  recipients: ExternalAccount[];
  pii: string[];
  warnings: string[];
  stats: { bridge: number; balance: number };
} {
  const items: WebItem[] = [];
  const seen = new Set<string>();
  const recipients = new Map<string, ExternalAccount>();
  const pii = new Set<string>();
  const c = {
    unknownStatus: 0,
    noAmount: 0,
    noDate: 0,
    noDirection: 0,
    badSecondary: 0,
    bridgeNoRecipient: 0,
    bridgeThirdParty: 0,
    noDetail: 0,
    bridge: 0,
    balance: 0,
  };
  const noAccount = new Map<string, number>();
  const unknownOwner = new Set<string>();

  for (const a of activities) {
    const detail = a.resource ? (opts.details.get(String(a.resource.id)) ?? null) : null;
    const r = classifyActivity(a, {
      range: opts.range,
      timeZone: opts.timeZone ?? APP_TIME_ZONE,
      accounts: opts.accounts,
      detail,
      holderNames: opts.holderNames ?? [],
    });
    if (activityStatus(a.status) === "unknown") c.unknownStatus++;
    if (r.kind === "skip") {
      for (const p of r.pii ?? []) pii.add(p);
      if (r.reason === "no_amount") c.noAmount++;
      else if (r.reason === "no_date") c.noDate++;
      else if (r.reason === "no_direction") c.noDirection++;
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
    for (const p of r.pii) pii.add(p);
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
      `Wise: ${c.noDirection} actividades sin dirección reconocible quedaron fuera. Corre con --capture y comparte la captura.`,
    );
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

  return {
    items,
    recipients: [...recipients.values()].sort((x, y) => (x.ref < y.ref ? -1 : x.ref > y.ref ? 1 : 0)),
    pii: [...pii],
    warnings,
    stats: { bridge: c.bridge, balance: c.balance },
  };
}
