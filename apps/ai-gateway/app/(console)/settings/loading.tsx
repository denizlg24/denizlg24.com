import { ConsolePage } from "@repo/console/page";
import { FactsSkeleton, TitleSkeleton } from "@/components/skeletons";

export default function Loading() {
  return (
    <ConsolePage width="narrow">
      <TitleSkeleton />
      <FactsSkeleton rows={4} />
      <FactsSkeleton rows={4} />
    </ConsolePage>
  );
}
