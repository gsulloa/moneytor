"use client";

import { useOptimistic, useState, useTransition } from "react";
import { toast } from "sonner";
import { resolveReviewAction } from "@/app/actions/sync-reviews";
import { CategoryPickerSheet } from "@/components/categorize/category-picker-sheet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { formatMoney } from "@/lib/money";
import type { ResolveReviewInput, ReviewInboxItem } from "@/lib/sync-reviews";
import {
  ENTRY_TYPE_LABELS,
  formatTransactionDate,
  type AccountOption,
  type CategoryOption,
  type EntryType,
} from "@/lib/transactions";
import { ReviewDismissDialog } from "./review-dismiss-dialog";
import { ReviewTransferDialog } from "./review-transfer-dialog";

const EMPTY: ReadonlySet<string> = new Set();
const CANDIDATE_TYPE_LABELS = { income: "Ingreso", expense: "Gasto", transfer: "Transferencia" };

export function ReviewInbox({
  items,
  accounts,
  categories,
  total,
}: {
  items: ReviewInboxItem[];
  accounts: AccountOption[];
  categories: CategoryOption[];
  total: number;
}) {
  const [isPending, startTransition] = useTransition();
  const [hidden, hide] = useOptimistic(EMPTY, (s, ids: string[]) => new Set([...s, ...ids]));
  const [picker, setPicker] = useState<{ reviewId: string; kind: EntryType } | null>(null);
  const [transferFor, setTransferFor] = useState<ReviewInboxItem | null>(null);
  const [dismissFor, setDismissFor] = useState<ReviewInboxItem | null>(null);

  const visible = items.filter((i) => !hidden.has(i.id));

  function run(id: string, payload: ResolveReviewInput) {
    startTransition(async () => {
      hide([id]);
      const r = await resolveReviewAction(payload);
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">{total} por revisar</p>
      {visible.map((item) => {
        const disabled = item.accountArchived || isPending;
        const out = item.direction === "out";
        return (
          <Card key={item.id}>
            <CardContent className="flex flex-col gap-2 text-sm">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <span>{formatTransactionDate(item.occurredAt)}</span>
                <span>·</span>
                <span>{item.accountName}</span>
                {item.accountArchived ? <Badge variant="outline">Archivada</Badge> : null}
                <span>·</span>
                <span>{item.providerLabel}</span>
              </div>
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-lg font-semibold">
                  {out ? "−" : "+"}
                  {formatMoney(item.amountMinor, item.currency)}
                </span>
                <span className="text-xs text-muted-foreground">{ENTRY_TYPE_LABELS[item.entryType]}</span>
              </div>
              <p>{item.description || "Sin glosa"}</p>
              <div className="flex flex-col gap-1">
                <div>
                  <Badge variant="secondary">{item.reasonLabel}</Badge>
                </div>
                <p className="text-xs text-muted-foreground">{item.reasonText}</p>
                <p className="text-xs text-muted-foreground">
                  En revisión desde {formatTransactionDate(item.firstSeenAt.slice(0, 10))}
                </p>
              </div>
              {item.duplicateHint ? (
                <p className="text-xs text-amber-700 dark:text-amber-400">{item.duplicateHint}</p>
              ) : null}
              {item.candidates.length > 0 ? (
                <ul className="flex flex-col gap-2 rounded-lg border p-2">
                  {item.candidates.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span>
                        {formatTransactionDate(c.occurredAt)} · {c.accountName} ·{" "}
                        {CANDIDATE_TYPE_LABELS[c.type]} · {formatMoney(c.amountMinor, c.currency)}
                        {c.note ? ` · ${c.note}` : ""}
                        {c.categoryName ? ` · ${c.categoryName}` : ""}
                      </span>
                      {c.convertible && !item.accountArchived ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={isPending}
                          onClick={() =>
                            run(item.id, {
                              action: "transfer_candidate",
                              reviewId: item.id,
                              candidateId: c.id,
                            })
                          }
                        >
                          Transferencia con este
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => setTransferFor(item)}
                >
                  Transferencia a otra cuenta
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => setPicker({ reviewId: item.id, kind: item.entryType })}
                >
                  Crear como {item.entryType === "expense" ? "gasto" : "ingreso"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={isPending}
                  onClick={() => setDismissFor(item)}
                >
                  Descartar
                </Button>
              </div>
            </CardContent>
          </Card>
        );
      })}

      <CategoryPickerSheet
        open={picker !== null}
        onOpenChange={(o) => {
          if (!o) setPicker(null);
        }}
        kind={picker?.kind ?? "expense"}
        categories={categories}
        title={picker?.kind === "income" ? "Crear como ingreso" : "Crear como gasto"}
        onPick={(c) => {
          if (!picker) return;
          const id = picker.reviewId;
          setPicker(null);
          run(id, { action: "entry", reviewId: id, categoryId: c.id });
        }}
      />
      <ReviewTransferDialog
        item={transferFor}
        accounts={accounts}
        pending={isPending}
        onOpenChange={(o) => {
          if (!o) setTransferFor(null);
        }}
        onSubmit={(payload) => {
          setTransferFor(null);
          run(payload.reviewId, payload);
        }}
      />
      <ReviewDismissDialog
        item={dismissFor}
        pending={isPending}
        onOpenChange={(o) => {
          if (!o) setDismissFor(null);
        }}
        onSubmit={(payload) => {
          setDismissFor(null);
          run(payload.reviewId, payload);
        }}
      />
    </div>
  );
}
