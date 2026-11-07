"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { saveCategoryAction } from "@/app/actions/categories";
import { CATEGORY_ICON_COMPONENTS } from "@/components/categories/category-icon";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  CATEGORY_COLORS,
  categoryColorVar,
  CATEGORY_ICON_NAMES,
  CATEGORY_KIND_LABELS,
  CATEGORY_KINDS,
  CATEGORY_NAME_MAX,
  normalizeCategoryColor,
  normalizeCategoryIcon,
  type CategoryColor,
  type CategoryKindValue,
} from "@/lib/categories";
import type { CategoryRow } from "@/server/categories";

type FieldErrors = Partial<Record<"name" | "kind" | "color" | "icon", string>>;

export function CategoryFormDialog({
  category,
  defaultKind,
  trigger,
}: {
  category?: CategoryRow;
  defaultKind?: CategoryKindValue;
  trigger: React.ReactElement;
}) {
  const [open, setOpen] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const initialKind = category?.kind ?? defaultKind ?? "expense";
  const initialColor = normalizeCategoryColor(category?.color);
  const initialIcon = normalizeCategoryIcon(category?.icon);

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setFieldErrors({});
      setFormError(null);
    }
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    startTransition(async () => {
      const res = await saveCategoryAction(formData);
      if (res.ok) {
        toast.success(res.message);
        setOpen(false);
        setFieldErrors({});
        setFormError(null);
      } else {
        setFieldErrors(res.fieldErrors ?? {});
        setFormError(res.message);
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger render={trigger} />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{category ? "Editar categoría" : "Nueva categoría"}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {category ? <input type="hidden" name="id" value={category.id} /> : null}

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="category-name">Nombre</Label>
            <Input
              id="category-name"
              name="name"
              defaultValue={category?.name}
              maxLength={CATEGORY_NAME_MAX}
              required
              autoFocus
              aria-invalid={!!fieldErrors.name}
            />
            {fieldErrors.name ? (
              <p className="text-sm text-destructive">{fieldErrors.name}</p>
            ) : null}
          </div>

          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 text-sm font-medium">Tipo</legend>
            <div className="grid grid-cols-2 gap-2">
              {CATEGORY_KINDS.map((value) => (
                <label
                  key={value}
                  className="flex cursor-pointer items-center justify-center rounded-lg border px-3 py-1.5 text-sm has-[:checked]:bg-primary has-[:checked]:text-primary-foreground has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
                >
                  <input
                    type="radio"
                    name="kind"
                    value={value}
                    defaultChecked={initialKind === value}
                    className="peer sr-only"
                  />
                  {CATEGORY_KIND_LABELS[value].singular}
                </label>
              ))}
            </div>
            {fieldErrors.kind ? (
              <p className="text-sm text-destructive">{fieldErrors.kind}</p>
            ) : null}
          </fieldset>

          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 text-sm font-medium">Color</legend>
            <div className="grid grid-cols-6 gap-2">
              {(Object.keys(CATEGORY_COLORS) as CategoryColor[]).map((key) => {
                const { label } = CATEGORY_COLORS[key];
                return (
                  <label
                    key={key}
                    title={label}
                    className="flex cursor-pointer items-center justify-center"
                  >
                    <input
                      type="radio"
                      name="color"
                      value={key}
                      defaultChecked={initialColor === key}
                      className="peer sr-only"
                    />
                    <span
                      className="size-8 rounded-full ring-offset-2 ring-offset-background peer-checked:ring-2 peer-checked:ring-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-ring"
                      style={{ backgroundColor: categoryColorVar(key) }}
                    />
                    <span className="sr-only">{label}</span>
                  </label>
                );
              })}
            </div>
            {fieldErrors.color ? (
              <p className="text-sm text-destructive">{fieldErrors.color}</p>
            ) : null}
          </fieldset>

          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 text-sm font-medium">Icono</legend>
            <div className="grid max-h-48 grid-cols-7 gap-2 overflow-y-auto p-1">
              {CATEGORY_ICON_NAMES.map((name) => {
                const Icon = CATEGORY_ICON_COMPONENTS[name];
                return (
                  <label key={name} title={name} className="flex cursor-pointer">
                    <input
                      type="radio"
                      name="icon"
                      value={name}
                      defaultChecked={initialIcon === name}
                      className="peer sr-only"
                    />
                    <span className="flex size-9 items-center justify-center rounded-lg border peer-checked:border-primary peer-checked:bg-muted peer-focus-visible:ring-2 peer-focus-visible:ring-ring">
                      <Icon className="size-5" aria-hidden="true" />
                    </span>
                    <span className="sr-only">{name}</span>
                  </label>
                );
              })}
            </div>
            {fieldErrors.icon ? (
              <p className="text-sm text-destructive">{fieldErrors.icon}</p>
            ) : null}
          </fieldset>

          {formError ? (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          ) : null}

          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>
              Cancelar
            </DialogClose>
            <Button type="submit" disabled={isPending}>
              {isPending ? "Guardando…" : "Guardar"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
