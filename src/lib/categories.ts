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

export const CATEGORY_COLORS = {
  slate: { label: "Gris", hex: "#64748b" },
  red: { label: "Rojo", hex: "#ef4444" },
  orange: { label: "Naranjo", hex: "#f97316" },
  amber: { label: "Ámbar", hex: "#f59e0b" },
  lime: { label: "Lima", hex: "#84cc16" },
  emerald: { label: "Esmeralda", hex: "#10b981" },
  teal: { label: "Turquesa", hex: "#14b8a6" },
  sky: { label: "Celeste", hex: "#0ea5e9" },
  blue: { label: "Azul", hex: "#3b82f6" },
  violet: { label: "Violeta", hex: "#8b5cf6" },
  pink: { label: "Rosado", hex: "#ec4899" },
  rose: { label: "Frambuesa", hex: "#f43f5e" },
} as const;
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

/** Hex de la paleta con fallback seguro para valores null/desconocidos de la DB. */
export function categoryColorHex(color: string | null | undefined): string {
  return CATEGORY_COLORS[normalizeCategoryColor(color)].hex;
}

/** Nombre de icono válido para la UI (fallback `tag`). */
export function normalizeCategoryIcon(icon: string | null | undefined): CategoryIconName {
  return (CATEGORY_ICON_NAMES as readonly string[]).includes(icon ?? "")
    ? (icon as CategoryIconName)
    : DEFAULT_CATEGORY_ICON;
}
