"use client";

import { formatDateTime } from "@repo/cloud-ui/format";
import { usePoll } from "@repo/cloud-ui/use-poll";
import { ConsoleSection, Facts, Figures } from "@repo/console/page";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useAccount } from "@/components/account-gate";
import {
  appHref,
  SIGNUP_LABELS,
  TENANT_MFA_LABELS,
} from "@/components/app-parts";
import { CopyValue } from "@/components/parts";
import { useAppDetail } from "@/components/record-context";
import { audiencesApi } from "@/lib/audiences-api";
import { hostOf } from "@/lib/format";
import { AUTH_ISSUER, SDK_PACKAGE } from "@/lib/tenants-api";

/** The tabs used to live in the hash; old links still land on the right one. */
const HASH_TABS: Record<string, string> = {
  access: "access",
  connections: "clients",
  clients: "clients",
  apis: "apis",
  users: "users",
  members: "members",
  settings: "settings",
};

function UrlValue({ url }: { url: string | null }) {
  if (!url) return <span className="text-muted-foreground">—</span>;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="font-mono text-xs underline-offset-4 hover:underline"
    >
      {hostOf(url)}
      {new URL(url).pathname !== "/" ? new URL(url).pathname : ""}
    </a>
  );
}

function AudienceLink({ id }: { id: string }) {
  const { data } = usePoll(audiencesApi.list, null);
  const name =
    data?.find((audience) => audience.id === id)?.name ?? "Shared audience";
  return (
    <Link
      href={`/audiences/${encodeURIComponent(id)}`}
      className="underline-offset-4 hover:underline"
    >
      {name}
    </Link>
  );
}

function AudienceName({ id }: { id: string }) {
  const account = useAccount();
  return account.superuser ? (
    <AudienceLink id={id} />
  ) : (
    <span>Shared audience</span>
  );
}

export default function AppOverview() {
  const { detail } = useAppDetail();
  const router = useRouter();
  const { tenant } = detail;

  useEffect(() => {
    const tab = HASH_TABS[window.location.hash.slice(1)];
    if (tab) router.replace(appHref(tenant.slug, tab));
  }, [router, tenant.slug]);

  return (
    <>
      <Figures
        figures={[
          {
            label: "People",
            value: tenant.userCount,
            href: appHref(tenant.slug, "users"),
          },
          {
            label: "Clients",
            value: detail.clients.length,
            href: appHref(tenant.slug, "clients"),
            detail: `${detail.clients.filter((client) => client.disabled).length} disabled`,
          },
          {
            label: "APIs",
            value: detail.resources.length,
            href: appHref(tenant.slug, "apis"),
          },
          {
            label: "Members",
            value: detail.members.length,
            href: appHref(tenant.slug, "members"),
          },
          {
            label: "Invitations",
            value: detail.invitations.length,
            tone: detail.invitations.length ? "warning" : "muted",
            href: appHref(tenant.slug, "access"),
          },
        ]}
      />
      <ConsoleSection label="Integration">
        <Facts
          items={[
            {
              label: "SDK",
              value: (
                <CopyValue value={SDK_PACKAGE} label="Copy package name" />
              ),
            },
            {
              label: "Issuer",
              value: <CopyValue value={AUTH_ISSUER} label="Copy issuer" />,
            },
            {
              label: "Client ids",
              value: detail.clients.length ? (
                <span className="flex flex-col gap-1">
                  {detail.clients.map((client) => (
                    <span
                      key={client.clientId}
                      className="flex min-w-0 items-center gap-2"
                    >
                      <span className="w-28 shrink-0 truncate text-xs text-muted-foreground">
                        {client.name ?? "Unnamed"}
                      </span>
                      <CopyValue
                        value={client.clientId}
                        label={`Copy ${client.name ?? "client"} id`}
                      />
                    </span>
                  ))}
                </span>
              ) : (
                <Link
                  href={appHref(tenant.slug, "clients/new")}
                  className="text-xs underline-offset-4 hover:underline"
                >
                  New client
                </Link>
              ),
            },
          ]}
        />
      </ConsoleSection>
      <ConsoleSection label="Sign-in">
        <Facts
          items={[
            { label: "New accounts", value: SIGNUP_LABELS[tenant.signup] },
            {
              label: "Two-factor",
              value: tenant.audienceId
                ? "Set by audience"
                : TENANT_MFA_LABELS[tenant.mfa],
            },
            {
              label: "Verified email",
              value: tenant.requireVerifiedEmail ? "Required" : "Not required",
            },
            {
              label: "Audience",
              value: tenant.audienceId ? (
                <AudienceName id={tenant.audienceId} />
              ) : (
                "—"
              ),
            },
            { label: "Homepage", value: <UrlValue url={tenant.homepageUrl} /> },
            { label: "Privacy", value: <UrlValue url={tenant.privacyUrl} /> },
            { label: "Terms", value: <UrlValue url={tenant.termsUrl} /> },
            { label: "Created", value: formatDateTime(tenant.createdAt) },
          ]}
        />
      </ConsoleSection>
    </>
  );
}
