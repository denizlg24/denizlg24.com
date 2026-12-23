import { ConsolePage } from "@repo/console/page";
import {
  FiguresSkeleton,
  TableSkeleton,
  TitleSkeleton,
} from "@/components/skeletons";

export default function Loading() {
  return (
    <ConsolePage className="gap-8">
      <TitleSkeleton />
      <FiguresSkeleton count={5} />
      <TableSkeleton rows={12} />
    </ConsolePage>
  );
}
