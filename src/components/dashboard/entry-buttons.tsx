import Link from "next/link";
import { Minus, Plus } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { QuickEntryTrigger } from "@/components/quick-entry/quick-entry-trigger";
import { cn } from "@/lib/utils";

const BIG =
  "flex h-14 cursor-pointer items-center justify-center gap-2 rounded-2xl text-base font-semibold outline-none transition-transform duration-150 focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100";

export function EntryButtons({ canRegister }: { canRegister: boolean }) {
  if (!canRegister) {
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="text-sm text-muted-foreground">
          Para registrar movimientos necesitas una cuenta activa.
        </p>
        <Link href="/cuentas" className={cn(buttonVariants({ variant: "outline", size: "sm" }), "min-h-11")}>
          Ir a Cuentas
        </Link>
      </div>
    );
  }
  return (
    <div className="grid grid-cols-2 gap-3">
      <QuickEntryTrigger
        payload={{ type: "expense", categoryId: null }}
        aria-label="Registrar gasto"
        className={cn(BIG, "bg-expense text-expense-foreground hover:bg-expense/90")}
      >
        <Minus className="size-6" aria-hidden="true" />
        Gasto
      </QuickEntryTrigger>
      <QuickEntryTrigger
        payload={{ type: "income", categoryId: null }}
        aria-label="Registrar ingreso"
        className={cn(BIG, "bg-income text-income-foreground hover:bg-income/90")}
      >
        <Plus className="size-6" aria-hidden="true" />
        Ingreso
      </QuickEntryTrigger>
    </div>
  );
}
