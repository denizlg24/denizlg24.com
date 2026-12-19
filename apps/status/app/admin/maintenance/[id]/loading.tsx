import { ConsolePage } from "@repo/console/page";
import { FactsSkeleton, TitleSkeleton } from "@/components/admin/skeletons";

export default function Loading() {
  return (
    <ConsolePage width="narrow" className="gap-8">
      <TitleSkeleton />
      <FactsSkeleton rows={3} />
    </ConsolePage>
  );
}
