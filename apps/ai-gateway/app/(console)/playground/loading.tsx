import { ConsolePage } from "@repo/console/page";
import { FormSkeleton, TitleSkeleton } from "@/components/skeletons";

export default function Loading() {
  return (
    <ConsolePage width="wide" className="gap-6">
      <TitleSkeleton />
      <div className="grid gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <FormSkeleton rows={4} />
        <FormSkeleton rows={5} />
      </div>
    </ConsolePage>
  );
}
