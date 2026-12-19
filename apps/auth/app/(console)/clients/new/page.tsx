"use client";

import { usePoll } from "@repo/cloud-ui/use-poll";
import { ConsolePage, ConsoleTitle, LoadFailure } from "@repo/console/page";
import type { OAuthClientCredentials } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import Link from "next/link";
import { useState } from "react";
import {
  ClientCreateForm,
  FIRST_PARTY_KINDS,
} from "@/components/client-create";
import { CredentialsReveal } from "@/components/client-parts";
import { OwnerOnly } from "@/components/gates";
import { FactsSkeleton } from "@/components/parts";
import { api } from "@/lib/api";

const CRUMBS = [{ href: "/clients", label: "Clients" }];

function NewClient() {
  const { data, error, reload } = usePoll(api.clients, null);
  const [created, setCreated] = useState<{
    name: string;
    credentials: OAuthClientCredentials;
  } | null>(null);

  return (
    <ConsolePage width="narrow" className="gap-8">
      <ConsoleTitle crumbs={CRUMBS} title="New client" />
      {created ? (
        <CredentialsReveal
          title={created.name}
          credentials={created.credentials}
          onDone={() => setCreated(null)}
        >
          <Button asChild variant="link" size="sm" className="w-fit">
            <Link
              href={`/clients/${encodeURIComponent(created.credentials.clientId)}`}
            >
              Open client
            </Link>
          </Button>
        </CredentialsReveal>
      ) : data ? (
        <ClientCreateForm
          kinds={FIRST_PARTY_KINDS}
          resources={data.resources}
          resourceNoun="resource"
          onCreate={async (input) => {
            const credentials = await api.createClient(input);
            setCreated({ name: input.name, credentials });
            void reload();
          }}
        />
      ) : error ? (
        <LoadFailure error={error} onRetry={() => void reload()} />
      ) : (
        <FactsSkeleton rows={4} />
      )}
    </ConsolePage>
  );
}

export default function NewClientPage() {
  return (
    <OwnerOnly title="New client">
      <NewClient />
    </OwnerOnly>
  );
}
