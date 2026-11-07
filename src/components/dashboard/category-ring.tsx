import { LayoutGrid } from "lucide-react";
import { CategoryIcon } from "@/components/categories/category-icon";
import { PeriodSwipe } from "@/components/dashboard/period-swipe";
import { QuickEntryTrigger } from "@/components/quick-entry/quick-entry-trigger";

type RingItem = { id: string; name: string; color: string | null; icon: string | null };

const SLOT_COUNT = 12;
const TRIGGER =
  "flex w-full max-w-[72px] cursor-pointer flex-col items-center gap-1 rounded-2xl p-1 outline-none transition-transform duration-150 focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100";

type Slot = { kind: "category"; item: RingItem } | { kind: "more" } | { kind: "empty" };

/**
 * Grilla 4x4: 4 íconos arriba, 2 a cada lado de la dona (2x2) y 4 abajo. El orden del DOM
 * coincide con el visual por filas y con el ranking (más gasto primero).
 */
export function CategoryRing({
  items,
  overflow,
  canRegister,
  donut,
  prevHref,
  nextHref,
}: {
  items: RingItem[];
  overflow: boolean;
  canRegister: boolean;
  donut: React.ReactNode;
  prevHref: string;
  nextHref: string;
}) {
  const slots: Slot[] = items.map((item) => ({ kind: "category", item }));
  if (overflow) slots.push({ kind: "more" });
  while (slots.length < SLOT_COUNT) slots.push({ kind: "empty" });

  const renderSlot = (slot: Slot, index: number) => {
    if (slot.kind === "empty") {
      return <div key={`empty-${index}`} aria-hidden="true" className="size-14" />;
    }
    if (slot.kind === "more") {
      const content = (
        <>
          <span className="flex size-14 items-center justify-center rounded-full bg-muted">
            <LayoutGrid className="size-7" aria-hidden="true" />
          </span>
          <span aria-hidden="true" className="w-full truncate text-center text-xs text-foreground">
            Más
          </span>
        </>
      );
      return canRegister ? (
        <QuickEntryTrigger
          key="more"
          payload={{ type: "expense", categoryId: null, expandCategories: true }}
          aria-label="Ver todas las categorías de gasto"
          className={TRIGGER}
        >
          {content}
        </QuickEntryTrigger>
      ) : (
        <div key="more" className="flex w-full max-w-[72px] flex-col items-center gap-1 p-1">
          {content}
        </div>
      );
    }
    const c = slot.item;
    const content = (
      <>
        <CategoryIcon icon={c.icon} color={c.color} className="size-14" iconClassName="size-7" />
        <span aria-hidden="true" className="w-full truncate text-center text-xs text-foreground">
          {c.name}
        </span>
      </>
    );
    return canRegister ? (
      <QuickEntryTrigger
        key={c.id}
        payload={{ type: "expense", categoryId: c.id }}
        aria-label={`Registrar gasto en ${c.name}`}
        className={TRIGGER}
      >
        {content}
      </QuickEntryTrigger>
    ) : (
      <div key={c.id} className="flex w-full max-w-[72px] flex-col items-center gap-1 p-1">
        {content}
      </div>
    );
  };

  return (
    <div className="mx-auto grid w-full max-w-sm grid-cols-4 justify-items-center gap-x-2 gap-y-3 md:max-w-md md:gap-x-4 lg:max-w-[440px]">
      {slots.slice(0, 5).map(renderSlot)}
      <PeriodSwipe
        prevHref={prevHref}
        nextHref={nextHref}
        className="col-span-2 row-span-2 w-full max-w-[180px] self-center md:max-w-[220px]"
      >
        {donut}
      </PeriodSwipe>
      {slots.slice(5).map((s, i) => renderSlot(s, i + 5))}
    </div>
  );
}
