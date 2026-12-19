"use client";

import { usePoll } from "@repo/cloud-ui/use-poll";
import { InlineEdit } from "@repo/console/inline-edit";
import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  MetaDot,
} from "@repo/console/page";
import { SettingList, SettingRow } from "@repo/console/settings";
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect } from "react";
import { toast } from "sonner";
import { useAccount, useRefreshAccount } from "@/components/account-gate";
import { CopyValue } from "@/components/parts";
import { enrollmentClient } from "@/lib/auth-client";
import { accountApi } from "@/lib/tenants-api";

const MAX_NAME_LENGTH = 100;

function LinkRow({
  href,
  label,
  value,
}: {
  href: string;
  label: string;
  value: ReactNode;
}) {
  return (
    <Link
      href={href}
      className="group -mx-2 flex items-center gap-4 px-2 py-3.5 transition-colors hover:bg-surface/60"
    >
      <span className="w-40 shrink-0 text-[13px] font-medium text-accent-strong">
        {label}
      </span>
      <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">
        {value}
      </span>
      <ChevronRight className="size-3.5 text-muted-foreground transition-colors group-hover:text-accent-strong" />
    </Link>
  );
}

export default function ProfilePage() {
  const account = useAccount();
  const refreshAccount = useRefreshAccount();
  const router = useRouter();
  const apps = usePoll(accountApi.connectedApps, null);
  const title = account.name || account.username || account.email;

  // `/account#connected-apps` predates the connected apps page.
  useEffect(() => {
    if (window.location.hash === "#connected-apps")
      router.replace("/account/apps");
  }, [router]);

  return (
    <ConsolePage width="narrow" className="gap-8">
      <ConsoleTitle
        title={title}
        meta={
          <>
            <span className="truncate">{account.email}</span>
            {account.username && account.username !== title ? (
              <>
                <MetaDot />
                <span>@{account.username}</span>
              </>
            ) : null}
            <MetaDot />
            <span>{account.realm}</span>
          </>
        }
      />
      <ConsoleSection label="Profile">
        <SettingList>
          <SettingRow label="Name" detail="Apps receive it as your name">
            <InlineEdit
              label="name"
              value={account.name}
              className="sm:w-64"
              validate={(draft) =>
                draft.trim().length === 0
                  ? "Required"
                  : draft.trim().length > MAX_NAME_LENGTH
                    ? `At most ${MAX_NAME_LENGTH} characters`
                    : null
              }
              onCommit={async (next) => {
                const { error } = await enrollmentClient.updateUser({
                  name: next.trim(),
                });
                if (error)
                  throw new Error(error.message ?? "Couldn't save the name");
                toast.success("Name saved");
                await refreshAccount();
              }}
            />
          </SettingRow>
          <SettingRow
            label="Email"
            detail={account.emailVerified ? "Verified" : "Not verified"}
          >
            <span className="text-[13px] text-accent-strong">
              {account.email}
            </span>
          </SettingRow>
          {account.username ? (
            <SettingRow label="Username">
              <span className="font-mono text-xs text-accent-strong">
                {account.username}
              </span>
            </SettingRow>
          ) : null}
          <SettingRow label="Account id">
            <CopyValue value={account.id} label="Copy account id" />
          </SettingRow>
        </SettingList>
      </ConsoleSection>
      <ConsoleSection label="Security and access">
        <div className="flex flex-col divide-y divide-border/60 border-y border-border/60">
          <LinkRow href="/security/password" label="Password" value="Change" />
          <LinkRow
            href="/security/two-factor"
            label="Two-factor"
            value={
              account.twoFactorEnabled ? (
                "On"
              ) : (
                <span className="text-status-warning">Off</span>
              )
            }
          />
          <LinkRow href="/security/passkeys" label="Passkeys" value="Manage" />
          <LinkRow
            href="/security/sessions"
            label="Sessions"
            value="Signed-in devices"
          />
          <LinkRow
            href="/account/apps"
            label="Connected apps"
            value={apps.data ? apps.data.length : "—"}
          />
        </div>
      </ConsoleSection>
    </ConsolePage>
  );
}
