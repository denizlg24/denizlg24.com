"use client";

import { ConsoleTitle, EmptyLine } from "@repo/console/page";
import { Button } from "@repo/ui/button";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { appHref } from "@/components/app-parts";
import { ClientRecord } from "@/components/client-record";
import { useAppDetail } from "@/components/record-context";

export default function AppClient() {
  const { clientId } = useParams<{ clientId: string }>();
  const router = useRouter();
  const { detail, reload } = useAppDetail();
  const { tenant } = detail;
  const client = detail.clients.find((entry) => entry.clientId === clientId);
  const crumbs = [
    { href: "/apps", label: "Apps" },
    { href: appHref(tenant.slug), label: tenant.name },
    { href: appHref(tenant.slug, "clients"), label: "Clients" },
  ];

  if (!client) {
    return (
      <>
        <ConsoleTitle crumbs={crumbs} title="Client not found" />
        <EmptyLine
          label={<span className="font-mono text-xs">{clientId}</span>}
          action={
            <Button asChild size="sm" variant="outline">
              <Link href={appHref(tenant.slug, "clients")}>All clients</Link>
            </Button>
          }
        />
      </>
    );
  }

  return (
    <ClientRecord
      client={client}
      resources={detail.resources}
      scope={{ kind: "app", slug: tenant.slug }}
      crumbs={crumbs}
      onChanged={reload}
      onDeleted={() => {
        router.replace(appHref(tenant.slug, "clients"));
        void reload();
      }}
    />
  );
}
