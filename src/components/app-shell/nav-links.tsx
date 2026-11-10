"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { NAV_ITEMS } from "./nav-items";

/** Presentacional: `pathname = null` renderiza los links sin estado activo (fallback de Suspense). */
export function NavList({
  variant,
  pathname,
}: {
  variant: "sidebar" | "bottom";
  pathname: string | null;
}) {
  return (
    <ul className={variant === "sidebar" ? "flex flex-col gap-1" : "grid grid-cols-5"}>
      {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
        const active = pathname !== null && (pathname === href || pathname.startsWith(href + "/"));
        return (
          <li key={href}>
            <Link
              href={href}
              aria-current={active ? "page" : undefined}
              className={cn(
                active
                  ? "bg-muted font-medium text-foreground"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
                variant === "sidebar"
                  ? "flex items-center gap-3 rounded-lg px-3 py-2 text-sm"
                  : "flex min-h-14 flex-col items-center justify-center gap-1 text-[11px]",
              )}
            >
              <Icon className="size-5 shrink-0" aria-hidden="true" />
              <span>{label}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function NavLinks({ variant }: { variant: "sidebar" | "bottom" }) {
  const pathname = usePathname();
  return <NavList variant={variant} pathname={pathname} />;
}
