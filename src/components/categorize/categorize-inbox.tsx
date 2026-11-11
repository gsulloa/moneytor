"use client";

import { useOptimistic, useState, useTransition } from "react";
import { Sparkles } from "lucide-react";
import { toast } from "sonner";
import {
  acceptSuggestionsAction,
  categorizeTransactionsAction,
  undoCategorizeAction,
} from "@/app/actions/categorize";
import { CategoryIcon } from "@/components/categories/category-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  CONFIDENCE_LABELS,
  type InboxItem,
  type MerchantGroup,
  type UndoEntry,
} from "@/lib/categorize-inbox";
import { formatMoney } from "@/lib/money";
import {
  ENTRY_TYPE_LABELS,
  formatTransactionDate,
  type CategoryOption,
  type EntryType,
} from "@/lib/transactions";
import { CategoryPickerSheet } from "./category-picker-sheet";

const EMPTY: ReadonlySet<string> = new Set();

type PickerState = { kind: EntryType; ids: string[]; title: string };

export function CategorizeInbox({
  items,
  groups,
  pendingCount,
  categories,
}: {
  items: InboxItem[];
  groups: MerchantGroup[];
  pendingCount: number;
  categories: CategoryOption[];
}) {
  const [isPending, startTransition] = useTransition();
  const [hidden, hide] = useOptimistic(EMPTY, (s, ids: string[]) => new Set([...s, ...ids]));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [picker, setPicker] = useState<PickerState | null>(null);

  const visibleItems = items.filter((i) => !hidden.has(i.id));
  const visibleGroups = groups.filter((g) => g.ids.some((id) => !hidden.has(id)));
  const selectedItems = visibleItems.filter((i) => selected.has(i.id));
  const selectedKinds = new Set(selectedItems.map((i) => i.type));
  const categoryById = new Map(categories.map((c) => [c.id, c]));
  // Solo propuestas de IA con confianza alta, sin sugerencia por historial y sin traspaso propio.
  const highIds = visibleItems
    .filter(
      (i) =>
        !i.suggestionId &&
        i.aiSuggestion !== null &&
        !i.aiSuggestion.ownTransfer &&
        i.aiSuggestion.categoryId !== null &&
        categoryById.has(i.aiSuggestion.categoryId) &&
        i.aiSuggestion.confidence === "high",
    )
    .map((i) => i.id);

  function toggle(id: string, on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function undo(categoryId: string, entries: UndoEntry[]) {
    startTransition(async () => {
      const r = await undoCategorizeAction({ categoryId, items: entries });
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    });
  }

  function undoGroups(groups: { categoryId: string; undo: UndoEntry[] }[]) {
    startTransition(async () => {
      const results = await Promise.all(
        groups.map((g) => undoCategorizeAction({ categoryId: g.categoryId, items: g.undo })),
      );
      const failed = results.find((r) => !r.ok);
      if (failed) toast.error(failed.message);
      else toast.success("Cambio deshecho.");
    });
  }

  function acceptAll(ids: string[]) {
    startTransition(async () => {
      hide(ids);
      const r = await acceptSuggestionsAction({ transactionIds: ids });
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      setSelected((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        return next;
      });
      toast.success(r.message, {
        duration: 8000,
        action: { label: "Deshacer", onClick: () => undoGroups(r.groups) },
      });
    });
  }

  function assign(ids: string[], category: CategoryOption) {
    startTransition(async () => {
      hide(ids);
      const r = await categorizeTransactionsAction({ transactionIds: ids, categoryId: category.id });
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      setSelected((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        return next;
      });
      const message =
        ids.length === 1 ? `Categorizado como «${category.name}».` : `${r.message} («${category.name}»)`;
      toast.success(message, {
        duration: 8000,
        action: { label: "Deshacer", onClick: () => undo(r.categoryId, r.undo) },
      });
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        {pendingCount === 1 ? "1 pendiente" : `${pendingCount} pendientes`}
      </p>

      {highIds.length > 0 ? (
        <Button
          variant="secondary"
          className="min-h-11 self-start"
          disabled={isPending}
          onClick={() => acceptAll(highIds)}
        >
          <Sparkles /> Aceptar todas las de confianza alta ({highIds.length})
        </Button>
      ) : null}

      {visibleGroups.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Por comercio</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y">
              {visibleGroups.map((g) => {
                const cat = g.suggestionId ? categoryById.get(g.suggestionId) : undefined;
                return (
                  <li key={g.key} className="flex flex-col gap-2 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium break-words">{g.label}</span>
                      <Badge variant="secondary">{ENTRY_TYPE_LABELS[g.type]}</Badge>
                      <span className="text-sm text-muted-foreground">{g.count} movimientos</span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {cat ? (
                        <Button
                          variant="secondary"
                          className="min-h-11"
                          disabled={isPending}
                          aria-label={`Asignar ${cat.name} a ${g.ids.length} movimientos de ${g.label}`}
                          onClick={() => assign(g.ids, cat)}
                        >
                          <CategoryIcon icon={cat.icon} color={cat.color} className="size-6" iconClassName="size-4" />
                          {`${cat.name} (${g.ids.length})`}
                        </Button>
                      ) : null}
                      <Button
                        variant="outline"
                        className="min-h-11"
                        disabled={isPending}
                        onClick={() =>
                          setPicker({ kind: g.type, ids: g.ids, title: `Categoría para ${g.label}` })
                        }
                      >
                        {`Asignar a ${g.ids.length}`}
                        {g.count > g.ids.length ? ` de ${g.count}` : ""}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardContent className="pb-24">
          <ul className="divide-y">
            {visibleItems.map((i) => {
              const cat = i.suggestionId ? categoryById.get(i.suggestionId) : undefined;
              // Prioridad: historial > IA. El aviso de traspaso solo sin sugerencia por historial.
              const ai = cat ? null : i.aiSuggestion;
              const aiCat = ai && !ai.ownTransfer && ai.categoryId ? categoryById.get(ai.categoryId) : undefined;
              return (
                <li key={i.id} className="flex flex-col gap-2 py-3">
                  <div className="flex items-start gap-3">
                    <label className="-ml-2 flex size-11 shrink-0 cursor-pointer items-center justify-center">
                      <Checkbox
                        checked={selected.has(i.id)}
                        onCheckedChange={(v) => toggle(i.id, v === true)}
                        aria-label={`Seleccionar ${i.note ?? "movimiento"}`}
                      />
                    </label>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium break-words">{i.note ?? "Sin descripción"}</p>
                      <p className="text-xs text-muted-foreground">
                        {formatTransactionDate(i.occurredAt)} · {i.accountName} · {ENTRY_TYPE_LABELS[i.type]}
                      </p>
                    </div>
                    <span
                      className={`font-semibold whitespace-nowrap tabular-nums ${i.type === "income" ? "text-income" : ""}`}
                    >
                      {i.type === "income"
                        ? `+${formatMoney(i.amountMinor, i.currency)}`
                        : formatMoney(-i.amountMinor, i.currency)}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2 pl-9">
                    {cat ? (
                      <Button
                        variant="secondary"
                        className="min-h-11"
                        disabled={isPending}
                        aria-label={`Asignar ${cat.name}`}
                        onClick={() => assign([i.id], cat)}
                      >
                        <CategoryIcon icon={cat.icon} color={cat.color} className="size-6" iconClassName="size-4" />
                        {cat.name}
                      </Button>
                    ) : ai && aiCat ? (
                      <Button
                        variant="secondary"
                        className="min-h-11"
                        disabled={isPending}
                        aria-label={`Aceptar propuesta ${aiCat.name}`}
                        onClick={() => assign([i.id], aiCat)}
                      >
                        <CategoryIcon icon={aiCat.icon} color={aiCat.color} className="size-6" iconClassName="size-4" />
                        {aiCat.name}
                        <Badge variant="outline">
                          <Sparkles className="size-3" />
                          IA · {CONFIDENCE_LABELS[ai.confidence]}
                        </Badge>
                      </Button>
                    ) : ai?.ownTransfer ? (
                      <p className="text-xs text-muted-foreground">¿Traspaso entre tus cuentas?</p>
                    ) : null}
                    <Button
                      variant="outline"
                      className="min-h-11"
                      disabled={isPending}
                      onClick={() => setPicker({ kind: i.type, ids: [i.id], title: "Elegir categoría" })}
                    >
                      Elegir categoría
                    </Button>
                  </div>
                  {ai?.reason ? (
                    <p className="pl-9 text-xs text-muted-foreground break-words">{ai.reason}</p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </CardContent>
      </Card>

      {selectedItems.length > 0 ? (
        <div className="fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-40 px-4 md:bottom-4">
          <div className="mx-auto flex max-w-lg flex-wrap items-center gap-2 rounded-2xl border bg-background p-3 shadow-lg">
            <span className="text-sm">
              {selectedItems.length === 1 ? "1 seleccionado" : `${selectedItems.length} seleccionados`}
            </span>
            <Button
              className="min-h-11"
              disabled={selectedKinds.size !== 1 || isPending}
              onClick={() =>
                setPicker({
                  kind: [...selectedKinds][0],
                  ids: selectedItems.map((i) => i.id),
                  title: `Categoría para ${selectedItems.length} movimientos`,
                })
              }
            >
              {selectedKinds.size > 1 ? "Selecciona solo gastos o solo ingresos" : "Asignar categoría"}
            </Button>
            <Button variant="ghost" className="min-h-11" onClick={() => setSelected(new Set())}>
              Limpiar
            </Button>
          </div>
        </div>
      ) : null}

      <CategoryPickerSheet
        open={picker !== null}
        onOpenChange={(o) => {
          if (!o) setPicker(null);
        }}
        kind={picker?.kind ?? "expense"}
        categories={categories}
        title={picker?.title ?? ""}
        onPick={(c) => {
          if (picker) assign(picker.ids, c);
        }}
      />
    </div>
  );
}
