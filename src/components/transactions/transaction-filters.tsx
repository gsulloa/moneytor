import Form from "next/form";
import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from "@/components/ui/native-select";
import { CATEGORY_KIND_LABELS, CATEGORY_KINDS } from "@/lib/categories";
import {
  buildMovimientosHref,
  hasActiveFilters,
  type AccountOption,
  type CategoryOption,
  type TransactionFilters as Filters,
} from "@/lib/transactions";

export function TransactionFilters({
  filters,
  accounts,
  categories,
}: {
  filters: Filters;
  accounts: AccountOption[];
  categories: CategoryOption[];
}) {
  return (
    <Form
      action="/movimientos"
      key={buildMovimientosHref(filters)}
      className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_auto_auto_auto] lg:items-end"
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="filter-account">Cuenta</Label>
        <NativeSelect
          id="filter-account"
          className="w-full"
          name="account"
          defaultValue={filters.accountId ?? ""}
        >
          <NativeSelectOption value="">Todas las cuentas</NativeSelectOption>
          {accounts.map((a) => (
            <NativeSelectOption key={a.id} value={a.id}>
              {a.name}
              {a.archived ? " (archivada)" : ""}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="filter-category">Categoría</Label>
        <NativeSelect
          id="filter-category"
          className="w-full"
          name="category"
          defaultValue={filters.uncategorized ? "none" : (filters.categoryId ?? "")}
        >
          <NativeSelectOption value="">Todas las categorías</NativeSelectOption>
          <NativeSelectOption value="none">Sin categoría</NativeSelectOption>
          {CATEGORY_KINDS.map((kind) => (
            <NativeSelectOptGroup key={kind} label={CATEGORY_KIND_LABELS[kind].plural}>
              {categories
                .filter((c) => c.kind === kind)
                .map((c) => (
                  <NativeSelectOption key={c.id} value={c.id}>
                    {c.name}
                    {c.archived ? " (archivada)" : ""}
                  </NativeSelectOption>
                ))}
            </NativeSelectOptGroup>
          ))}
        </NativeSelect>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="filter-from">Desde</Label>
        <Input id="filter-from" type="date" name="from" defaultValue={filters.from ?? ""} />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="filter-to">Hasta</Label>
        <Input id="filter-to" type="date" name="to" defaultValue={filters.to ?? ""} />
      </div>
      <div className="flex items-center gap-2">
        <Button type="submit" variant="secondary">
          Filtrar
        </Button>
        {hasActiveFilters(filters) ? (
          <Link href="/movimientos" className={buttonVariants({ variant: "ghost" })}>
            Limpiar
          </Link>
        ) : null}
      </div>
    </Form>
  );
}
