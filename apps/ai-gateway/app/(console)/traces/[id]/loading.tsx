import { ConsolePage } from "@repo/console/page";
import {
  FactsSkeleton,
  FiguresSkeleton,
  TableSkeleton,
  TitleSkeleton,
} from "@/components/skeletons";

export default function Loading() {
  return (
    <ConsolePage width="wide" className="gap-8">
      <TitleSkeleton />
      <FiguresSkeleton />
      <div className="grid gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <TableSkeleton rows={8} bar={false} />
        <FactsSkeleton rows={10} />
      </div>
    </ConsolePage>
  );
}
