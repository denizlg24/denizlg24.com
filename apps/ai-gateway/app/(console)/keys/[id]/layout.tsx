import {
  ConsolePage,
  ConsoleTabs,
  ConsoleTitle,
  MetaDot,
} from "@repo/console/page";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { KeyStateLine, KeySwitch } from "@/components/key-parts";
import { PageRefresh } from "@/components/page-refresh";
import { Ago } from "@/components/time";
import { signedIn } from "@/lib/auth";
import { loadKey } from "@/lib/keys";

export default async function KeyLayout({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: ReactNode;
}) {
  if (!(await signedIn())) return null;
  const key = await loadKey((await params).id);
  if (!key) notFound();
  return (
    <ConsolePage className="gap-8">
      <PageRefresh every={10_000} />
      <ConsoleTitle
        crumbs={[{ href: "/keys", label: "Keys" }]}
        title={key.name}
        meta={
          <>
            <KeyStateLine apiKey={key} />
            <MetaDot />
            <span>{key.prefix}…</span>
            <MetaDot />
            <span>
              used <Ago at={key.lastUsedAt} />
            </span>
            {key.expiresAt === null ? null : (
              <>
                <MetaDot />
                <span>
                  expires <Ago at={key.expiresAt} />
                </span>
              </>
            )}
          </>
        }
        actions={<KeySwitch apiKey={key} />}
      />
      <ConsoleTabs
        tabs={[
          { href: `/keys/${key.id}`, label: "Limits", exact: true },
          { href: `/keys/${key.id}/usage`, label: "Usage" },
          { href: `/keys/${key.id}/settings`, label: "Settings" },
        ]}
      />
      {children}
    </ConsolePage>
  );
}
