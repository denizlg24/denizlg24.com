"use client";

import { ConsoleTitle, EmptyLine } from "@repo/console/page";
import type { OAuthClientCredentials } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import Link from "next/link";
import { useState } from "react";
import { appHref, canAdminister } from "@/components/app-parts";
import { APP_KINDS, ClientCreateForm } from "@/components/client-create";
import { CredentialsReveal } from "@/components/client-parts";
import { useAppDetail } from "@/components/record-context";
import { tenantsApi } from "@/lib/tenants-api";

export default function NewAppClient() {
  const { detail, reload } = useAppDetail();
  const { tenant } = detail;
  const [created, setCreated] = useState<{
    name: string;
    credentials: OAuthClientCredentials;
  } | null>(null);
  const crumbs = [
    { href: "/apps", label: "Apps" },
    { href: appHref(tenant.slug), label: tenant.name },
    { href: appHref(tenant.slug, "clients"), label: "Clients" },
  ];

  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <ConsoleTitle crumbs={crumbs} title="New client" />
      {created ? (
        <CredentialsReveal
          title={created.name}
          credentials={created.credentials}
          onDone={() => setCreated(null)}
        >
          <Button asChild variant="link" size="sm" className="w-fit">
            <Link
              href={appHref(
                tenant.slug,
                `clients/${encodeURIComponent(created.credentials.clientId)}`,
              )}
            >
              Open client
            </Link>
          </Button>
        </CredentialsReveal>
      ) : detail.resources.length === 0 ? (
        <EmptyLine
          label="Add an API first: every client gets tokens for at least one."
          action={
            canAdminister(tenant.access) ? (
              <Button asChild size="sm" variant="outline">
                <Link href={appHref(tenant.slug, "apis")}>Add API</Link>
              </Button>
            ) : null
          }
        />
      ) : (
        <ClientCreateForm
          kinds={APP_KINDS}
          resources={detail.resources}
          resourceNoun="API"
          onCreate={async (input) => {
            const credentials = await tenantsApi.createClient(
              tenant.slug,
              input,
            );
            setCreated({ name: input.name, credentials });
            await reload();
          }}
        />
      )}
    </div>
  );
}
