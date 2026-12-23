import { TableSkeleton } from "@/components/skeletons";

export default function Loading() {
  return <TableSkeleton rows={6} bar={false} />;
}
