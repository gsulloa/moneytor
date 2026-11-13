"use client";

import Link from "next/link";
import {
  DASHBOARD_CURRENCY_COOKIE,
  DASHBOARD_CURRENCY_COOKIE_MAX_AGE,
  parseCurrencyCookie,
} from "@/lib/dashboard";
import { cn } from "@/lib/utils";

function rememberCurrency(code: string) {
  if (parseCurrencyCookie(code) === null) return;
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${DASHBOARD_CURRENCY_COOKIE}=${code}; Path=/; Max-Age=${DASHBOARD_CURRENCY_COOKIE_MAX_AGE}; SameSite=Lax${secure}`;
}

export function CurrencyChips({
  links,
}: {
  links: { code: string; href: string; active: boolean }[];
}) {
  if (links.length <= 1) return null;
  return (
    <div role="group" aria-label="Moneda" className="flex flex-wrap gap-2">
      {links.map((l) => (
        <Link
          key={l.code}
          href={l.href}
          onClick={() => rememberCurrency(l.code)}
          aria-current={l.active ? "true" : undefined}
          className={cn(
            "inline-flex min-h-11 cursor-pointer items-center rounded-full border px-4 text-sm font-medium tabular-nums outline-none transition-colors duration-150 focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card motion-reduce:transition-none",
            l.active
              ? "border-transparent bg-primary text-primary-foreground"
              : "bg-card text-foreground hover:bg-muted",
          )}
        >
          {l.code}
        </Link>
      ))}
    </div>
  );
}
