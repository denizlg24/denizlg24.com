import type { Metadata } from "next";
import { Suspense } from "react";
import { OperationsFeed } from "./operations";

export const metadata: Metadata = { title: "operations" };

export default function OperationsPage() {
  return (
    <Suspense>
      <OperationsFeed />
    </Suspense>
  );
}
