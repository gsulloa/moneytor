import { z } from "zod";

export const CATEGORY_KINDS = ["expense", "income"] as const;
export type CategoryKindValue = (typeof CATEGORY_KINDS)[number];

export const CATEGORY_KIND_LABELS: Record<
  CategoryKindValue,
  { singular: string; plural: string }
> = {
  expense: { singular: "Gasto", plural: "Gastos" },
  income: { singular: "Ingreso", plural: "Ingresos" },
};

/** Tono por tema (contraste >= 3:1 contra fondo y tarjeta). Debe coincidir con `--cat-*` de globals.css. */
export const CATEGORY_COLORS = {
  slate: { label: "Gris", light: "#475569", dark: "#94a3b8" },
  red: { label: "Rojo", light: "#dc2626", dark: "#f87171" },
  orange: { label: "Naranjo", light: "#ea580c", dark: "#fb923c" },
  amber: { label: "Ámbar", light: "#b45309", dark: "#fbbf24" },
  lime: { label: "Lima", light: "#4d7c0f", dark: "#a3e635" },
  emerald: { label: "Esmeralda", light: "#059669", dark: "#34d399" },
  teal: { label: "Turquesa", light: "#0d9488", dark: "#2dd4bf" },
  sky: { label: "Celeste", light: "#0284c7", dark: "#38bdf8" },
  blue: { label: "Azul", light: "#2563eb", dark: "#60a5fa" },
  violet: { label: "Violeta", light: "#7c3aed", dark: "#a78bfa" },
  pink: { label: "Rosado", light: "#db2777", dark: "#f472b6" },
  rose: { label: "Frambuesa", light: "#e11d48", dark: "#fb7185" },
} as const;
/** Color de "Otras" en la dona (no es una categoría guardada). */
export const CATEGORY_OTHER_COLOR = { light: "#64748b", dark: "#64748b" } as const;

export type CategoryColor = keyof typeof CATEGORY_COLORS;
export const CATEGORY_COLOR_KEYS = Object.keys(CATEGORY_COLORS) as [
  CategoryColor,
  ...CategoryColor[],
];
export const DEFAULT_CATEGORY_COLOR: CategoryColor = "slate";

// Nombres kebab-case de lucide. El mapa a componentes vive en
// src/components/categories/category-icon.tsx y DEBE tener exactamente estas claves.
export const CATEGORY_ICON_NAMES = [
  "utensils", "shopping-cart", "shopping-bag", "coffee", "car", "bus", "fuel", "plane",
  "house", "zap", "wifi", "smartphone", "laptop", "heart-pulse", "pill", "dumbbell",
  "graduation-cap", "book-open", "popcorn", "gamepad-2", "shirt", "gift", "paw-print",
  "baby", "receipt", "wrench", "landmark", "briefcase", "banknote", "coins", "hand-coins",
  "piggy-bank", "trending-up", "tag", "circle-ellipsis",
] as const;
export type CategoryIconName = (typeof CATEGORY_ICON_NAMES)[number];
export const DEFAULT_CATEGORY_ICON: CategoryIconName = "tag";

export type DefaultCategory = {
  name: string;
  kind: CategoryKindValue;
  color: CategoryColor;
  icon: CategoryIconName;
};
export const DEFAULT_CATEGORIES: readonly DefaultCategory[] = [
  { name: "Comida", kind: "expense", color: "orange", icon: "utensils" },
  { name: "Transporte", kind: "expense", color: "sky", icon: "car" },
  { name: "Vivienda", kind: "expense", color: "amber", icon: "house" },
  { name: "Salud", kind: "expense", color: "red", icon: "heart-pulse" },
  { name: "Ocio", kind: "expense", color: "violet", icon: "popcorn" },
  { name: "Sueldo", kind: "income", color: "emerald", icon: "briefcase" },
  { name: "Otros ingresos", kind: "income", color: "teal", icon: "coins" },
];

export const CATEGORY_NAME_MAX = 40;

export const categoryInputSchema = z.object({
  name: z
    .string({ error: "Escribe un nombre." })
    .trim()
    .min(1, { error: "Escribe un nombre." })
    .max(CATEGORY_NAME_MAX, { error: `Máximo ${CATEGORY_NAME_MAX} caracteres.` }),
  kind: z.enum(CATEGORY_KINDS, { error: "Elige si es de ingreso o de gasto." }),
  color: z.enum(CATEGORY_COLOR_KEYS, { error: "Elige un color de la paleta." }),
  icon: z.enum(CATEGORY_ICON_NAMES, { error: "Elige un icono de la lista." }),
});
export type CategoryInput = z.infer<typeof categoryInputSchema>;

export const categoryIdSchema = z.uuid({ error: "Categoría inválida." });

/** Clave de color válida para la UI (fallback `slate`). */
export function normalizeCategoryColor(color: string | null | undefined): CategoryColor {
  return color && color in CATEGORY_COLORS ? (color as CategoryColor) : DEFAULT_CATEGORY_COLOR;
}

/** Color de la categoría para el tema activo: `var(--cat-<clave>)` (fallback slate). Sin JS de tema. */
export function categoryColorVar(color: string | null | undefined): string {
  return `var(--cat-${normalizeCategoryColor(color)})`;
}
export const CATEGORY_OTHER_COLOR_VAR = "var(--cat-other)";

/** Nombre de icono válido para la UI (fallback `tag`). */
export function normalizeCategoryIcon(icon: string | null | undefined): CategoryIconName {
  return (CATEGORY_ICON_NAMES as readonly string[]).includes(icon ?? "")
    ? (icon as CategoryIconName)
    : DEFAULT_CATEGORY_ICON;
}
