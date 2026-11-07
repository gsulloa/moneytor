"use client";

import { Delete } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AmountKey } from "@/lib/amount-expression";

const KEY_BASE =
  "flex h-14 min-w-14 cursor-pointer select-none items-center justify-center rounded-2xl bg-muted text-2xl font-medium tabular-nums text-foreground outline-none transition-transform duration-150 focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-popover active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-40";
const KEY_OP = "bg-secondary font-semibold";

export function AmountKeypad({
  decimalEnabled,
  onKey,
  onEquals,
}: {
  decimalEnabled: boolean;
  onKey: (k: AmountKey) => void;
  onEquals: () => void;
}) {
  const digit = (d: AmountKey) => (
    <button key={d} type="button" className={KEY_BASE} onClick={() => onKey(d)}>
      {d}
    </button>
  );

  return (
    <div role="group" aria-label="Teclado numérico" className="grid grid-cols-4 gap-2">
      {digit("7")}
      {digit("8")}
      {digit("9")}
      <button
        type="button"
        aria-label="Menos"
        className={cn(KEY_BASE, KEY_OP)}
        onClick={() => onKey("-")}
      >
        {"−"}
      </button>
      {digit("4")}
      {digit("5")}
      {digit("6")}
      <button
        type="button"
        aria-label="Más"
        className={cn(KEY_BASE, KEY_OP)}
        onClick={() => onKey("+")}
      >
        +
      </button>
      {digit("1")}
      {digit("2")}
      {digit("3")}
      <button
        type="button"
        aria-label="Igual"
        className={cn(KEY_BASE, KEY_OP, "row-span-2 h-auto")}
        onClick={onEquals}
      >
        =
      </button>
      <button
        type="button"
        aria-label="Coma decimal"
        disabled={!decimalEnabled}
        className={KEY_BASE}
        onClick={() => onKey(",")}
      >
        ,
      </button>
      {digit("0")}
      <button
        type="button"
        aria-label="Borrar"
        className={KEY_BASE}
        onClick={() => onKey("backspace")}
      >
        <Delete className="size-6" aria-hidden="true" />
      </button>
    </div>
  );
}
