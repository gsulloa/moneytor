// #116: saldo más reciente de un archivo de banco (puro). Sin literales BigInt.
import type { BankFormatMovement } from "./types.ts";

export type FileBalance = { asOf: string; balanceMinor: number };

export function latestFileBalance(movements: readonly BankFormatMovement[]): FileBalance | null {
  const rows = movements.filter((m) => m.balanceMinor !== null);
  if (rows.length === 0) return null;
  const signed = (m: BankFormatMovement) => (m.direction === "in" ? m.amountMinor : -m.amountMinor);
  const bal = (m: BankFormatMovement) => m.balanceMinor as number;
  const first = rows[0];
  const last = rows[rows.length - 1];

  let order: "asc" | "desc" | null;
  if (first.date < last.date) order = "asc";
  else if (first.date > last.date) order = "desc";
  else if (rows.length === 1) order = "asc";
  else {
    let asc = true;
    let desc = true;
    for (let i = 0; i < rows.length - 1; i++) {
      if (bal(rows[i + 1]) !== bal(rows[i]) + signed(rows[i + 1])) asc = false;
      if (bal(rows[i]) !== bal(rows[i + 1]) + signed(rows[i])) desc = false;
    }
    order = asc ? "asc" : desc ? "desc" : null;
  }
  if (order === null) return null;

  let maxDate = rows[0].date;
  for (const r of rows) if (r.date > maxDate) maxDate = r.date;
  const sameDay = rows.filter((r) => r.date === maxDate);
  const pick = order === "asc" ? sameDay[sameDay.length - 1] : sameDay[0];
  return { asOf: maxDate, balanceMinor: bal(pick) };
}

/** Rechaza el saldo de un archivo con fecha futura (`asOf > today`); `rejected` avisa al usuario. */
export function acceptFileBalance(
  balance: FileBalance | null,
  today: string,
): { balance: FileBalance | null; rejected: boolean } {
  if (balance !== null && balance.asOf > today) return { balance: null, rejected: true };
  return { balance, rejected: false };
}
