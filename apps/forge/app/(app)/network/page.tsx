"use client";

import { Suspense } from "react";
import {
  DnsAnswers,
  Findings,
  PublicEndpoints,
  Tunnels,
} from "@/components/network/edge";
import { MissingSnapshot, useNetwork } from "@/components/network/frame";
import { Router } from "@/components/network/host";
import { networkFindings } from "@/lib/network";

function Overview() {
  const overview = useNetwork().data;
  if (!overview) return null;
  const snapshot = overview.snapshot;
  const hostAddresses = new Set(
    (snapshot?.links ?? []).flatMap((link) =>
      link.addresses.map((address) => address.address),
    ),
  );
  return (
    <>
      <Findings findings={networkFindings(overview)} />
      {snapshot ? (
        <>
          <Tunnels tunnels={snapshot.tunnels} />
          <PublicEndpoints snapshot={snapshot} />
          <Router upnp={snapshot.upnp} hostAddresses={hostAddresses} />
          <DnsAnswers snapshot={snapshot} />
        </>
      ) : (
        <MissingSnapshot error={overview.error} />
      )}
    </>
  );
}

export default function NetworkPage() {
  return (
    <Suspense>
      <Overview />
    </Suspense>
  );
}
