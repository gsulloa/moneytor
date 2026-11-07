import { Plus } from "lucide-react";
import { CategoryActions } from "@/components/categories/category-actions";
import { CategoryFormDialog } from "@/components/categories/category-form-dialog";
import { CategoryIcon } from "@/components/categories/category-icon";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CATEGORY_KIND_LABELS, CATEGORY_KINDS } from "@/lib/categories";
import { requireUser } from "@/server/auth";
import { listCategories, type CategoryRow } from "@/server/categories";

function CategoryList({ rows, muted }: { rows: CategoryRow[]; muted?: boolean }) {
  return (
    <ul className="divide-y">
      {rows.map((c) => (
        <li key={c.id} className="flex items-center gap-3 py-2">
          <CategoryIcon icon={c.icon} color={c.color} />
          <span className={muted ? "flex-1 truncate text-muted-foreground" : "flex-1 truncate"}>
            {c.name}
          </span>
          <CategoryActions category={c} />
        </li>
      ))}
    </ul>
  );
}

export async function CategoriesSection() {
  const userId = await requireUser();
  const rows = await listCategories(userId);
  const active = rows.filter((c) => c.archivedAt === null);
  const archived = rows.filter((c) => c.archivedAt !== null);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 lg:grid-cols-2">
        {CATEGORY_KINDS.map((kind) => {
          const items = active.filter((c) => c.kind === kind);
          const { plural } = CATEGORY_KIND_LABELS[kind];
          return (
            <Card key={kind}>
              <CardHeader className="flex flex-row items-center justify-between gap-2">
                <CardTitle>
                  {plural}{" "}
                  <span className="text-sm font-normal text-muted-foreground">
                    ({items.length})
                  </span>
                </CardTitle>
                <CategoryFormDialog
                  defaultKind={kind}
                  trigger={
                    <Button variant="outline" size="sm">
                      <Plus /> Agregar
                    </Button>
                  }
                />
              </CardHeader>
              <CardContent>
                {items.length > 0 ? (
                  <CategoryList rows={items} />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    No tienes categorías de {plural.toLowerCase()} activas.
                  </p>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {archived.length > 0 ? (
        <details className="rounded-xl border p-4">
          <summary className="cursor-pointer text-sm font-medium">
            Archivadas ({archived.length})
          </summary>
          <div className="mt-3 flex flex-col gap-3">
            {CATEGORY_KINDS.map((kind) => {
              const items = archived.filter((c) => c.kind === kind);
              if (items.length === 0) return null;
              return (
                <div key={kind}>
                  <h3 className="text-xs font-medium uppercase text-muted-foreground">
                    {CATEGORY_KIND_LABELS[kind].plural}
                  </h3>
                  <CategoryList rows={items} muted />
                </div>
              );
            })}
          </div>
        </details>
      ) : null}
    </div>
  );
}
