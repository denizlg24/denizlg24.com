import { Suspense } from "react";
import { Overview } from "./_overview/overview";

export default function OverviewPage() {
  return (
    <Suspense>
      <Overview />
    </Suspense>
  );
}
