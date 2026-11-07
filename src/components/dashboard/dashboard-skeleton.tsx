export function DashboardSkeleton() {
  return (
    <div className="flex flex-col gap-4 lg:gap-6" aria-hidden="true">
      <div className="h-[560px] rounded-2xl bg-muted motion-safe:animate-pulse lg:h-[420px]" />
      <div className="grid gap-4 lg:grid-cols-2 lg:gap-6">
        <div className="h-48 rounded-2xl bg-muted motion-safe:animate-pulse" />
        <div className="h-48 rounded-2xl bg-muted motion-safe:animate-pulse" />
        <div className="h-48 rounded-2xl bg-muted motion-safe:animate-pulse" />
        <div className="h-48 rounded-2xl bg-muted motion-safe:animate-pulse" />
      </div>
    </div>
  );
}
