import { FactsSkeleton, TableSkeleton } from "@/components/admin/skeletons";

export default function Loading() {
  return (
    <div className="flex flex-col gap-10">
      <FactsSkeleton />
      <TableSkeleton rows={6} bar={false} />
    </div>
  );
}
