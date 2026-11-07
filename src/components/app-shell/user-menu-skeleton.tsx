export function UserMenuSkeleton() {
  return (
    <div className="flex items-center gap-3">
      <div className="size-8 animate-pulse rounded-full bg-muted" />
      <div className="hidden h-4 w-24 animate-pulse rounded bg-muted sm:block" />
    </div>
  );
}
