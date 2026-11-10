"use client";

import Link from "next/link";
import { CategoryIcon } from "@/components/categories/category-icon";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { ENTRY_TYPE_LABELS, type CategoryOption, type EntryType } from "@/lib/transactions";

export function CategoryPickerSheet({
  open,
  onOpenChange,
  kind,
  categories,
  title,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: EntryType;
  categories: CategoryOption[]; // ya filtradas (activas, sin «Por categorizar»)
  title: string;
  onPick: (category: CategoryOption) => void;
}) {
  const ofKind = categories.filter((c) => c.kind === kind);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="inset-x-0 mx-auto max-h-[85dvh] w-full max-w-lg overflow-y-auto rounded-t-2xl border-x-0 pb-[max(1rem,env(safe-area-inset-bottom))] sm:border-x"
      >
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{ENTRY_TYPE_LABELS[kind]}</SheetDescription>
        </SheetHeader>
        {ofKind.length === 0 ? (
          <p className="px-4 text-sm text-muted-foreground">
            No tienes categorías de {kind === "expense" ? "gasto" : "ingreso"} activas.{" "}
            <Link href="/categorias" className="underline">
              Ir a Categorías
            </Link>
          </p>
        ) : (
          <div className="grid grid-cols-4 gap-2 px-4">
            {ofKind.map((c) => (
              <button
                key={c.id}
                type="button"
                className="flex min-h-11 cursor-pointer flex-col items-center gap-1 rounded-xl p-1 hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none"
                onClick={() => {
                  onPick(c);
                  onOpenChange(false);
                }}
              >
                <CategoryIcon icon={c.icon} color={c.color} className="size-12" iconClassName="size-6" />
                <span className="w-full truncate text-center text-xs">{c.name}</span>
              </button>
            ))}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
