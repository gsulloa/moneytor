import Form from "next/form";
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { PeriodKind } from "@/lib/periods";
import { cn } from "@/lib/utils";

export type PeriodNavProps = {
  label: string; // formatDashboardPeriodLabel
  kindLinks: { kind: PeriodKind; label: string; href: string; active: boolean }[];
  prevHref: string;
  nextHref: string;
  todayHref: string | null; // null si ya es el periodo actual
  rangeForm: { start: string; end: string; currency: string | null } | null; // solo en kind === "range"
  invalidRange: boolean;
};

const ARROW =
  "flex size-11 cursor-pointer items-center justify-center rounded-full outline-none transition-transform duration-150 hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100";

export function PeriodNav({
  label,
  kindLinks,
  prevHref,
  nextHref,
  todayHref,
  rangeForm,
  invalidRange,
}: PeriodNavProps) {
  return (
    <div className="flex flex-col gap-3">
      {invalidRange ? (
        <p role="status" className="text-sm text-expense">
          El rango no es válido (desde debe ser anterior o igual a hasta, máximo 366 días).
          Mostrando el mes actual.
        </p>
      ) : null}

      <nav aria-label="Tipo de periodo">
        <ul className="grid grid-cols-5 gap-1 rounded-xl bg-muted p-1">
          {kindLinks.map((k) => (
            <li key={k.kind}>
              <Link
                href={k.href}
                aria-current={k.active ? "true" : undefined}
                className={cn(
                  "flex min-h-11 cursor-pointer items-center justify-center rounded-lg px-1 text-sm outline-none transition-colors duration-150 focus-visible:ring-[3px] focus-visible:ring-ring motion-reduce:transition-none",
                  k.active
                    ? "bg-card font-semibold text-foreground shadow-sm"
                    : "text-foreground/80 hover:bg-card/60",
                )}
              >
                {k.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <div className="flex items-center justify-between gap-2">
        <Link href={prevHref} aria-label="Periodo anterior" className={ARROW}>
          <ChevronLeft className="size-5" aria-hidden="true" />
        </Link>
        <div className="flex min-w-0 flex-col items-center gap-1">
          <h2 className="truncate text-base font-semibold tabular-nums first-letter:uppercase sm:text-lg">
            {label}
          </h2>
          {todayHref ? (
            <Link
              href={todayHref}
              aria-label="Ir al periodo actual"
              className={cn(buttonVariants({ variant: "outline", size: "sm" }), "min-h-11 cursor-pointer")}
            >
              Hoy
            </Link>
          ) : null}
        </div>
        <Link href={nextHref} aria-label="Periodo siguiente" className={ARROW}>
          <ChevronRight className="size-5" aria-hidden="true" />
        </Link>
      </div>

      {rangeForm ? (
        <Form action="/dashboard" className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="periodo" value="rango" />
          {rangeForm.currency ? <input type="hidden" name="moneda" value={rangeForm.currency} /> : null}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="dashboard-desde">Desde</Label>
            <Input
              id="dashboard-desde"
              type="date"
              name="desde"
              defaultValue={rangeForm.start}
              required
              className="h-11 w-auto"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="dashboard-hasta">Hasta</Label>
            <Input
              id="dashboard-hasta"
              type="date"
              name="hasta"
              defaultValue={rangeForm.end}
              required
              className="h-11 w-auto"
            />
          </div>
          <Button type="submit" variant="outline" className="h-11 cursor-pointer">
            Ver
          </Button>
        </Form>
      ) : null}
    </div>
  );
}
