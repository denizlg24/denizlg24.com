"use client";

import { Suspense } from "react";
import { MissingSnapshot, useNetwork } from "@/components/network/frame";
import { Interfaces, Listeners } from "@/components/network/host";
import { ALL, agentQuery, LIVE_MS } from "@/lib/queries";
import { useQuery } from "@/lib/query";

function HostTab() {
  const overview = useNetwork().data;
  const agent = useQuery(agentQuery, ALL, { intervalMs: LIVE_MS });
  if (!overview) return null;
  if (!overview.snapshot) return <MissingSnapshot error={overview.error} />;
  return (
    <>
      <Interfaces
        links={overview.snapshot.links}
        rates={agent.data?.agent?.host.network ?? []}
      />
      <Listeners listeners={overview.snapshot.listeners} />
    </>
  );
}

export default function HostPage() {
  return (
    <Suspense>
      <HostTab />
    </Suspense>
  );
}
