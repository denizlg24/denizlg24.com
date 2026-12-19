"use client";

import { usePoll } from "@repo/cloud-ui/use-poll";
import {
  ConsolePage,
  ConsoleTitle,
  EmptyLine,
  LoadFailure,
} from "@repo/console/page";
import { Button } from "@repo/ui/button";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ClientRecord } from "@/components/client-record";
import { OwnerOnly } from "@/components/gates";
import { FactsSkeleton, TitleSkeleton } from "@/components/parts";
import { api } from "@/lib/api";
import type { ClientScope } from "@/lib/client-scope";

const CRUMBS = [{ href: "/clients", label: "Clients" }];
const FIRST_PARTY: ClientScope = { kind: "first-party" };

function Client({ clientId }: { clientId: string }) {
  const router = useRouter();
  const { data, error, reload } = usePoll(api.clients, null);
  const client = data?.clients.find((entry) => entry.clientId === clientId);

  if (!data) {
    return (
      <ConsolePage className="gap-8">
        {error ? (
          <LoadFailure error={error} onRetry={() => void reload()} />
        ) : (
          <>
            <TitleSkeleton />
            <FactsSkeleton />
          </>
        )}
      </ConsolePage>
    );
  }
  if (!client) {
    return (
      <ConsolePage className="gap-8">
        <ConsoleTitle crumbs={CRUMBS} title="Client not found" />
        <EmptyLine
          label={<span className="font-mono text-xs">{clientId}</span>}
          action={
            <Button asChild size="sm" variant="outline">
              <Link href="/clients">All clients</Link>
            </Button>
          }
        />
      </ConsolePage>
    );
  }
  return (
    <ConsolePage className="gap-8">
      <ClientRecord
        client={client}
        resources={data.resources}
        scope={FIRST_PARTY}
        crumbs={CRUMBS}
        onChanged={reload}
        onDeleted={() => router.replace("/clients")}
      />
    </ConsolePage>
  );
}

export default function ClientPage() {
  const { clientId } = useParams<{ clientId: string }>();
  return (
    <OwnerOnly title="Client">
      <Client clientId={decodeURIComponent(clientId)} />
    </OwnerOnly>
  );
}
