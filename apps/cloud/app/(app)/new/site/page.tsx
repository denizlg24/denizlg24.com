import type { Metadata } from "next";
import { Suspense } from "react";
import { RepositoryPicker } from "@/components/import/repo-picker";

export const metadata: Metadata = { title: "import" };

export default function ImportPage() {
  return (
    <Suspense>
      <RepositoryPicker />
    </Suspense>
  );
}
