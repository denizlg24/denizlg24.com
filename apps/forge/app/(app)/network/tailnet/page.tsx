"use client";

import { Suspense } from "react";
import { MissingSnapshot, useNetwork } from "@/components/network/frame";
import { Tailnet } from "@/components/network/host";

function TailnetTab() {
  const overview = useNetwork().data;
  if (!overview) return null;
  if (!overview.snapshot) return <MissingSnapshot error={overview.error} />;
  return <Tailnet tailnet={overview.snapshot.tailnet} />;
}

export default function TailnetPage() {
  return (
    <Suspense>
      <TailnetTab />
    </Suspense>
  );
}
