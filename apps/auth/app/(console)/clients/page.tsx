"use client";

import { usePoll } from "@repo/cloud-ui/use-poll";
import {
  ConsolePage,
  ConsoleTitle,
  EmptyLine,
  LoadFailure,
} from "@repo/console/page";
import { Button } from "@repo/ui/button";
import { Plus } from "lucide-react";
import Link from "next/link";
import { ClientTable, ClientTableSkeleton } from "@/components/client-table";
import { OwnerOnly } from "@/components/gates";
import { api } from "@/lib/api";

function Clients() {
  const { data, error, reload } = usePoll(api.clients, null);
  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Clients"
        meta={
          data ? (
            <span>
              {data.clients.length} clients ·{" "}
              {
                data.clients.filter((client) => client.kind === "dynamic")
                  .length
              }{" "}
              self-registered
            </span>
          ) : null
        }
        actions={
          <Button asChild size="sm">
            <Link href="/clients/new">
              <Plus />
              New client
            </Link>
          </Button>
        }
      />
      {data ? (
        <ClientTable
          clients={data.clients}
          resources={data.resources}
          resourceNoun="resource"
          hrefOf={(client) => `/clients/${encodeURIComponent(client.clientId)}`}
          empty={
            <EmptyLine
              label="No clients"
              action={
                <Button asChild size="sm" variant="outline">
                  <Link href="/clients/new">New client</Link>
                </Button>
              }
            />
          }
        />
      ) : error ? (
        <LoadFailure error={error} onRetry={() => void reload()} />
      ) : (
        <ClientTableSkeleton />
      )}
    </ConsolePage>
  );
}

export default function ClientsPage() {
  return (
    <OwnerOnly title="Clients">
      <Clients />
    </OwnerOnly>
  );
}
