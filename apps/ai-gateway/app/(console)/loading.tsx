import { ConsolePage } from "@repo/console/page";
import {
  ChartsSkeleton,
  FiguresSkeleton,
  TitleSkeleton,
} from "@/components/skeletons";

export default function Loading() {
  return (
    <ConsolePage>
      <TitleSkeleton />
      <FiguresSkeleton count={8} />
      <ChartsSkeleton />
    </ConsolePage>
  );
}
