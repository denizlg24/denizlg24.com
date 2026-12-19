import { Skeleton } from "@repo/ui/skeleton";
import { FiguresSkeleton } from "@/components/admin/skeletons";

export default function Loading() {
  return (
    <div className="flex flex-col gap-8">
      <Skeleton className="h-7 w-96 max-w-full" />
      <FiguresSkeleton count={3} />
      <Skeleton className="aspect-[16/7] w-full" />
    </div>
  );
}
