import { ConsolePage } from "@repo/console/page";
import {
  FiguresSkeleton,
  TableSkeleton,
  TitleSkeleton,
} from "@/components/admin/skeletons";

export default function Loading() {
  return (
    <ConsolePage>
      <TitleSkeleton />
      <FiguresSkeleton />
      <TableSkeleton rows={4} bar={false} />
      <TableSkeleton rows={10} bar={false} />
    </ConsolePage>
  );
}
