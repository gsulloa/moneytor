import {
  Baby,
  Banknote,
  BookOpen,
  Briefcase,
  Bus,
  Car,
  CircleEllipsis,
  Coffee,
  Coins,
  Dumbbell,
  Fuel,
  Gamepad2,
  Gift,
  GraduationCap,
  HandCoins,
  HeartPulse,
  House,
  Landmark,
  Laptop,
  PawPrint,
  Pill,
  PiggyBank,
  Plane,
  Popcorn,
  Receipt,
  Shirt,
  ShoppingBag,
  ShoppingCart,
  Smartphone,
  Tag,
  TrendingUp,
  Utensils,
  Wifi,
  Wrench,
  Zap,
  type LucideIcon,
} from "lucide-react";
import {
  categoryColorVar,
  normalizeCategoryIcon,
  type CategoryIconName,
} from "@/lib/categories";
import { cn } from "@/lib/utils";

export const CATEGORY_ICON_COMPONENTS: Record<CategoryIconName, LucideIcon> = {
  utensils: Utensils,
  "shopping-cart": ShoppingCart,
  "shopping-bag": ShoppingBag,
  coffee: Coffee,
  car: Car,
  bus: Bus,
  fuel: Fuel,
  plane: Plane,
  house: House,
  zap: Zap,
  wifi: Wifi,
  smartphone: Smartphone,
  laptop: Laptop,
  "heart-pulse": HeartPulse,
  pill: Pill,
  dumbbell: Dumbbell,
  "graduation-cap": GraduationCap,
  "book-open": BookOpen,
  popcorn: Popcorn,
  "gamepad-2": Gamepad2,
  shirt: Shirt,
  gift: Gift,
  "paw-print": PawPrint,
  baby: Baby,
  receipt: Receipt,
  wrench: Wrench,
  landmark: Landmark,
  briefcase: Briefcase,
  banknote: Banknote,
  coins: Coins,
  "hand-coins": HandCoins,
  "piggy-bank": PiggyBank,
  "trending-up": TrendingUp,
  tag: Tag,
  "circle-ellipsis": CircleEllipsis,
};

export function CategoryIcon({
  icon,
  color,
  className,
  iconClassName,
}: {
  icon: string | null;
  color: string | null;
  className?: string;
  iconClassName?: string;
}) {
  const c = categoryColorVar(color);
  const Icon = CATEGORY_ICON_COMPONENTS[normalizeCategoryIcon(icon)];
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-9 shrink-0 items-center justify-center rounded-full",
        className,
      )}
      style={{
        color: c,
        backgroundColor: `color-mix(in srgb, ${c} var(--cat-tint), transparent)`,
      }}
    >
      <Icon className={cn("size-5", iconClassName)} />
    </span>
  );
}
