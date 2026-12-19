import type { Metadata } from "next";
import { Suspense } from "react";
import { CreateView } from "@/components/create/create-view";

export const metadata: Metadata = { title: "new" };

export default function NewPage() {
  return (
    <Suspense>
      <CreateView />
    </Suspense>
  );
}
