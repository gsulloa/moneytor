"use client";

import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  convertToTransferAction,
  getConversionCandidatesAction,
  revertConversionAction,
} from "@/app/actions/transfer-conversions";
import { useTransactionOptions } from "@/components/transactions/transaction-options";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatMinorForInput, formatMoney } from "@/lib/money";
import {
  formatTransactionDate,
  type EntryType,
  type TransactionListItem,
} from "@/lib/transactions";
import {
  CONVERSION_MATCH_DAYS,
  oppositeEntryType,
  type AnnotatedCandidate,
} from "@/lib/transfer-conversion";

type Mode = "pair" | "create";

function CandidateList({
  items,
  selectedId,
  disabled,
  onSelect,
}: {
  items: AnnotatedCandidate[];
  selectedId: string | null;
  disabled: boolean;
  onSelect: (id: string | null) => void;
}) {
  return (
    <ul className="divide-y">
      {items.map((c) => {
        const checked = selectedId === c.id;
        return (
          <li key={c.id}>
            <label className="flex cursor-pointer items-center gap-2 py-1.5 text-sm">
              <Checkbox
                checked={checked}
                disabled={disabled}
                onCheckedChange={(v) => onSelect(v === true ? c.id : null)}
                aria-label={`Seleccionar ${formatMoney(c.amountMinor, c.currency)} de ${c.accountName}`}
              />
              <span className="whitespace-nowrap">{formatTransactionDate(c.occurredAt)}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate">
                  {c.accountName}
                  {c.accountArchived ? " (archivada)" : ""}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {c.categoryName ?? "Sin categoría"}
                  {c.note ? ` · ${c.note}` : ""}
                </span>
                {c.match === "fx" ? (
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    {c.rate ? `Tasa ${c.rate.text}` : "sin banda para este par"}
                    {c.rate && !c.rate.inBand ? <Badge variant="outline">fuera de banda</Badge> : null}
                  </span>
                ) : null}
              </span>
              <span className="whitespace-nowrap tabular-nums">
                {formatMoney(c.amountMinor, c.currency)}
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}

export function ConvertTransferDialog({
  transaction,
  trigger,
}: {
  transaction: TransactionListItem;
  trigger: React.ReactElement;
}) {
  const uid = useId();
  const { accounts } = useTransactionOptions();
  const entryType = transaction.type as EntryType;
  const otherLabel = oppositeEntryType(entryType) === "income" ? "ingresos" : "gastos";
  const currency = transaction.account.currency;

  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>("pair");
  const [pending, startTransition] = useTransition();

  // Emparejar
  const [suggested, setSuggested] = useState<AnnotatedCandidate[] | null>(null);
  const [suggestedError, setSuggestedError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [searchAccount, setSearchAccount] = useState("");
  const [searchFrom, setSearchFrom] = useState("");
  const [searchTo, setSearchTo] = useState("");
  const [searchQ, setSearchQ] = useState("");
  const [results, setResults] = useState<AnnotatedCandidate[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  // Crear la otra pata
  const otherAccounts = accounts.filter((a) => !a.archived && a.id !== transaction.account.id);
  const [targetId, setTargetId] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(transaction.occurredAt);

  const target = otherAccounts.find((a) => a.id === targetId) ?? null;
  const sameCurrency = target !== null && target.currency === currency;

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (!next) return;
    setMode("pair");
    setSuggested(null);
    setSuggestedError(null);
    setSelectedId(null);
    setSearchAccount("");
    setSearchFrom("");
    setSearchTo("");
    setSearchQ("");
    setResults(null);
    setNextCursor(null);
    setSearchError(null);
    setTargetId(otherAccounts[0]?.id ?? "");
    setAmount("");
    setDate(transaction.occurredAt);
    startTransition(async () => {
      const r = await getConversionCandidatesAction({ sourceId: transaction.id });
      if (r.ok) setSuggested(r.candidates);
      else setSuggestedError(r.message);
    });
  }

  function search(cursor?: string) {
    startTransition(async () => {
      const r = await getConversionCandidatesAction({
        sourceId: transaction.id,
        search: {
          ...(searchAccount ? { accountId: searchAccount } : {}),
          ...(searchFrom ? { from: searchFrom } : {}),
          ...(searchTo ? { to: searchTo } : {}),
          ...(searchQ.trim() ? { q: searchQ.trim() } : {}),
          ...(cursor ? { cursor } : {}),
        },
      });
      if (!r.ok) {
        setSearchError(r.message);
        return;
      }
      setSearchError(null);
      setResults((prev) => (cursor && prev ? [...prev, ...r.candidates] : r.candidates));
      setNextCursor(r.nextCursor);
    });
  }

  function submit() {
    const input =
      mode === "pair"
        ? selectedId
          ? { mode: "pair" as const, sourceId: transaction.id, counterpartId: selectedId }
          : null
        : {
            mode: "create" as const,
            sourceId: transaction.id,
            accountId: targetId,
            amount: sameCurrency ? formatMinorForInput(transaction.amountMinor, currency) : amount,
            occurredAt: date,
          };
    if (!input) return;
    startTransition(async () => {
      const r = await convertToTransferAction(input);
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      setOpen(false);
      toast.success(r.message, {
        action: {
          label: "Deshacer",
          onClick: () =>
            startTransition(async () => {
              const u = await revertConversionAction(r.groupId);
              if (u.ok) toast.success(u.message);
              else toast.error(u.message);
            }),
        },
      });
    });
  }

  const description =
    entryType === "expense"
      ? `Este gasto de «${transaction.account.name}» pasará a ser la salida de una transferencia.`
      : `Este ingreso en «${transaction.account.name}» pasará a ser la entrada de una transferencia.`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger render={trigger} />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Convertir en transferencia</DialogTitle>
          <DialogDescription>
            {description} Conserva su fecha, monto e identificador del banco; el saldo de la cuenta
            no cambia.
          </DialogDescription>
        </DialogHeader>

        <ToggleGroup
          aria-label="Modo de conversión"
          value={[mode]}
          onValueChange={(v) => {
            if (v[0]) setMode(v[0] as Mode);
          }}
          variant="outline"
          size="sm"
          spacing={0}
          className="flex-wrap"
        >
          <ToggleGroupItem value="pair" className="cursor-pointer">
            Emparejar con un movimiento
          </ToggleGroupItem>
          <ToggleGroupItem value="create" className="cursor-pointer">
            Crear la otra pata
          </ToggleGroupItem>
        </ToggleGroup>

        {mode === "pair" ? (
          <div className="flex max-h-[50vh] flex-col gap-4 overflow-y-auto">
            <section className="flex flex-col gap-1">
              <h3 className="text-sm font-medium">Sugeridos (±{CONVERSION_MATCH_DAYS} días)</h3>
              {suggestedError ? <p className="text-sm text-destructive">{suggestedError}</p> : null}
              {!suggested && !suggestedError ? (
                <p className="text-sm text-muted-foreground">Cargando…</p>
              ) : null}
              {suggested && suggested.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No hay {otherLabel} sueltos en otras cuentas a ±{CONVERSION_MATCH_DAYS} días.
                </p>
              ) : null}
              {suggested && suggested.length > 0 ? (
                <CandidateList
                  items={suggested}
                  selectedId={selectedId}
                  disabled={pending}
                  onSelect={setSelectedId}
                />
              ) : null}
            </section>

            <section className="flex flex-col gap-2">
              <h3 className="text-sm font-medium">Buscar otro movimiento</h3>
              <form
                className="grid gap-2 sm:grid-cols-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  search();
                }}
              >
                <div className="flex flex-col gap-1.5 sm:col-span-2">
                  <Label htmlFor={`${uid}-s-account`}>Cuenta</Label>
                  <NativeSelect
                    id={`${uid}-s-account`}
                    className="w-full"
                    value={searchAccount}
                    onChange={(e) => setSearchAccount(e.target.value)}
                  >
                    <option value="">Todas las cuentas</option>
                    {accounts
                      .filter((a) => a.id !== transaction.account.id)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} · {a.currency}
                          {a.archived ? " (archivada)" : ""}
                        </option>
                      ))}
                  </NativeSelect>
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${uid}-s-from`}>Desde</Label>
                  <Input
                    id={`${uid}-s-from`}
                    type="date"
                    value={searchFrom}
                    onChange={(e) => setSearchFrom(e.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${uid}-s-to`}>Hasta</Label>
                  <Input
                    id={`${uid}-s-to`}
                    type="date"
                    value={searchTo}
                    onChange={(e) => setSearchTo(e.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1.5 sm:col-span-2">
                  <Label htmlFor={`${uid}-s-q`}>Nota contiene…</Label>
                  <Input
                    id={`${uid}-s-q`}
                    value={searchQ}
                    maxLength={100}
                    onChange={(e) => setSearchQ(e.target.value)}
                  />
                </div>
                <div className="sm:col-span-2">
                  <Button type="submit" variant="outline" size="sm" disabled={pending}>
                    Buscar
                  </Button>
                </div>
              </form>
              {searchError ? <p className="text-sm text-destructive">{searchError}</p> : null}
              {results && results.length === 0 ? (
                <p className="text-sm text-muted-foreground">Sin resultados.</p>
              ) : null}
              {results && results.length > 0 ? (
                <CandidateList
                  items={results}
                  selectedId={selectedId}
                  disabled={pending}
                  onSelect={setSelectedId}
                />
              ) : null}
              {nextCursor ? (
                <div>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={pending}
                    onClick={() => search(nextCursor)}
                  >
                    Ver más
                  </Button>
                </div>
              ) : null}
            </section>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${uid}-target`}>
                {entryType === "expense" ? "Cuenta destino" : "Cuenta origen"}
              </Label>
              <NativeSelect
                id={`${uid}-target`}
                className="w-full"
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
              >
                {otherAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} · {a.currency}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${uid}-amount`}>
                {target && !sameCurrency ? `Monto en ${target.currency}` : `Monto (${currency})`}
              </Label>
              <Input
                id={`${uid}-amount`}
                inputMode="decimal"
                autoComplete="off"
                value={sameCurrency ? formatMinorForInput(transaction.amountMinor, currency) : amount}
                disabled={sameCurrency}
                onChange={(e) => setAmount(e.target.value)}
              />
              {sameCurrency ? (
                <p className="text-xs text-muted-foreground">Misma moneda: el monto es el mismo.</p>
              ) : null}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${uid}-date`}>Fecha</Label>
              <Input
                id={`${uid}-date`}
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Si sincronizas esa cuenta con bank-sync, usa la fecha real del movimiento en esa
                cuenta: el enlace automático tolera hasta ±{CONVERSION_MATCH_DAYS} días.
              </p>
            </div>
            <p className="text-xs text-muted-foreground">
              ¿Pasó por una billetera con saldo (Global66, Wise)? Son dos transferencias: tu banco →
              billetera por el monto exacto, y billetera → destino por lo que salió de la billetera.
            </p>
          </div>
        )}

        <DialogFooter>
          {mode === "pair" ? (
            <Button disabled={!selectedId || pending} onClick={submit}>
              Convertir
            </Button>
          ) : (
            <Button
              disabled={
                !target || !date || (!sameCurrency && amount.trim() === "") || pending
              }
              onClick={submit}
            >
              Crear transferencia
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
