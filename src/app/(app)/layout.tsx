import Link from "next/link";
import { Suspense } from "react";
import { NavLinks, NavList } from "@/components/app-shell/nav-links";
import { UserMenu } from "@/components/app-shell/user-menu";
import { UserMenuSkeleton } from "@/components/app-shell/user-menu-skeleton";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-full flex-1 flex-col">
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b bg-background/95 px-4 backdrop-blur">
        <Link href="/dashboard" className="font-semibold">
          moneytor
        </Link>
        <Suspense fallback={<UserMenuSkeleton />}>
          <UserMenu />
        </Suspense>
      </header>
      <div className="flex flex-1">
        <aside className="hidden w-60 shrink-0 border-r md:block">
          <nav aria-label="Principal" className="sticky top-14 p-3">
            <Suspense fallback={<NavList variant="sidebar" pathname={null} />}>
              <NavLinks variant="sidebar" />
            </Suspense>
          </nav>
        </aside>
        <main className="flex-1 px-4 py-6 pb-24 md:px-8 md:pb-6">{children}</main>
      </div>
      <nav
        aria-label="Principal"
        className="fixed inset-x-0 bottom-0 z-30 border-t bg-background pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        <Suspense fallback={<NavList variant="bottom" pathname={null} />}>
          <NavLinks variant="bottom" />
        </Suspense>
      </nav>
    </div>
  );
}
