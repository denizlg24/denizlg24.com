"use client";

import { EmptyLine } from "@repo/console/page";
import { Button } from "@repo/ui/button";
import { Plus } from "lucide-react";
import Link from "next/link";
import { appHref, IntegrationLine } from "@/components/app-parts";
import { ClientTable } from "@/components/client-table";
import { useAppDetail } from "@/components/record-context";

export default function AppClients() {
  const { detail } = useAppDetail();
  const slug = detail.tenant.slug;
  const canCreate = detail.resources.length > 0;
  const create = (
    <Button asChild size="sm" variant="outline">
      <Link href={appHref(slug, "clients/new")}>
        <Plus />
        New client
      </Link>
    </Button>
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <IntegrationLine />
        {canCreate && detail.clients.length > 0 ? create : null}
      </div>
      <ClientTable
        clients={detail.clients}
        resources={detail.resources}
        resourceNoun="API"
        hrefOf={(client) =>
          appHref(slug, `clients/${encodeURIComponent(client.clientId)}`)
        }
        empty={
          canCreate ? (
            <EmptyLine label="No clients" action={create} />
          ) : (
            <EmptyLine
              label="Add an API first: every client gets tokens for at least one."
              action={
                <Button asChild size="sm" variant="outline">
                  <Link href={appHref(slug, "apis")}>Add API</Link>
                </Button>
              }
            />
          )
        }
      />
    </div>
  );
}
