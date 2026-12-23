import { ConsolePage } from "@repo/console/page";
import { MetricsSkeleton, TitleSkeleton } from "@/components/skeletons";

export default function Loading() {
  return (
    <ConsolePage className="gap-8">
      <TitleSkeleton />
      <MetricsSkeleton figures={5} />
    </ConsolePage>
  );
}
