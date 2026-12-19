import { ConsolePage } from "@repo/console/page";
import { Skeleton } from "@repo/ui/skeleton";

export function TitleSkeleton({ tabs = false }: { tabs?: boolean }) {
  return (
    <div className="flex flex-col gap-3">
      <Skeleton className="h-3 w-24" />
      <Skeleton className="h-9 w-64 max-w-full" />
      <Skeleton className="h-3 w-96 max-w-full" />
      {tabs ? <Skeleton className="mt-3 h-px w-full" /> : null}
    </div>
  );
}

export function FiguresSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div className="grid grid-cols-2 gap-x-8 gap-y-5 sm:grid-cols-3 lg:flex lg:gap-x-12">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="flex flex-col gap-2">
          <Skeleton className="h-2.5 w-16" />
          <Skeleton className="h-7 w-12" />
        </div>
      ))}
    </div>
  );
}

export function TableSkeleton({
  rows = 12,
  bar = true,
}: {
  rows?: number;
  bar?: boolean;
}) {
  return (
    <div className="flex flex-col gap-4">
      {bar ? <Skeleton className="h-7 w-full sm:w-64" /> : null}
      <div className="flex flex-col">
        <div className="flex h-8 items-center border-b">
          <Skeleton className="h-2.5 w-14" />
        </div>
        {Array.from({ length: rows }, (_, index) => (
          <div
            key={index}
            className="flex h-9 items-center gap-4 border-b border-border/60"
          >
            <Skeleton className="size-2 rounded-full" />
            <Skeleton
              className="h-3.5"
              style={{ width: `${28 + ((index * 17) % 40)}%` }}
            />
            <Skeleton className="ml-auto hidden h-3 w-20 md:block" />
            <Skeleton className="h-3 w-10" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function FactsSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="flex flex-col">
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          className="grid h-10 grid-cols-[10rem_1fr] items-center gap-8 border-b border-border/60"
        >
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-3.5" style={{ width: `${30 + index * 7}%` }} />
        </div>
      ))}
    </div>
  );
}

export function ListPageSkeleton({ rows }: { rows?: number }) {
  return (
    <ConsolePage className="gap-6">
      <TitleSkeleton />
      <TableSkeleton rows={rows} />
    </ConsolePage>
  );
}

export function RecordPageSkeleton({ tabs = false }: { tabs?: boolean }) {
  return (
    <ConsolePage className="gap-8">
      <TitleSkeleton tabs={tabs} />
      <FactsSkeleton />
      <TableSkeleton rows={6} bar={false} />
    </ConsolePage>
  );
}
