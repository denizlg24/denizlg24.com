"use client";

import { formatDateTime } from "@repo/cloud-ui/format";
import {
  ConsoleSection,
  EmptyLine,
  Facts,
  Figures,
  TABLE_ROW,
} from "@repo/console/page";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { Age, CopyValue, HeadCell } from "@/components/parts";
import { useUserDetail } from "@/components/record-context";
import { ROLE_LABEL, STATUS_LABEL, statusOf } from "@/lib/users";

const PASSKEY_ROW =
  "grid grid-cols-[minmax(0,1fr)_4rem] items-center gap-x-4 md:grid-cols-[minmax(0,1fr)_8rem_6rem_5rem]";

function Yes({ on, off = "No" }: { on: boolean; off?: string }) {
  return on ? (
    <span>Yes</span>
  ) : (
    <span className="text-status-warning">{off}</span>
  );
}

export default function UserOverview() {
  const { detail } = useUserDetail();
  const { user, sessions, passkeys, grants, memberships } = detail;
  const status = statusOf(user);
  const activeTokens = grants.reduce(
    (sum, grant) => sum + grant.activeTokens,
    0,
  );

  return (
    <>
      <Figures
        figures={[
          { label: "Sessions", value: sessions.length },
          {
            label: "Apps",
            value: grants.length,
            detail: `${activeTokens} active tokens`,
          },
          {
            label: "Passkeys",
            value: passkeys.length,
            tone: passkeys.length ? "default" : "muted",
          },
          {
            label: "Last seen",
            value: user.lastSeenAt ? <Age value={user.lastSeenAt} /> : "—",
            tone: user.lastSeenAt ? "default" : "muted",
          },
        ]}
      />
      <ConsoleSection label="Account">
        <Facts
          items={[
            {
              label: "Id",
              value: <CopyValue value={user.id} label="Copy id" />,
            },
            { label: "Realm", value: user.realm },
            {
              label: "Role",
              value: ROLE_LABEL[user.role ?? "none"] ?? user.role,
            },
            {
              label: "Status",
              value: (
                <span
                  className={cn(
                    status === "banned" && "text-status-critical",
                    status === "inactive" && "text-status-warning",
                  )}
                >
                  {STATUS_LABEL[status]}
                  {user.status && user.status !== "active" && !user.banned
                    ? ` · ${user.status}`
                    : null}
                </span>
              ),
            },
            {
              label: "Email",
              value: (
                <span className="flex flex-wrap items-center gap-x-2">
                  <span className="break-all">{user.email}</span>
                  {user.emailVerified ? null : (
                    <span className="text-xs text-status-warning">
                      unverified
                    </span>
                  )}
                </span>
              ),
            },
            {
              label: "Two-factor",
              value: <Yes on={user.twoFactorEnabled} off="Off" />,
            },
            { label: "Created", value: formatDateTime(user.createdAt) },
            {
              label: "Last seen",
              value: user.lastSeenAt
                ? formatDateTime(user.lastSeenAt)
                : "Never",
            },
            {
              label: "Audiences",
              value: user.audiences.length ? user.audiences.join(", ") : "—",
            },
            {
              label: "Manages",
              value: memberships.length ? (
                <span className="flex flex-wrap gap-x-3 gap-y-1">
                  {memberships.map((membership) => (
                    <Link
                      key={membership.slug}
                      href={`/apps/${encodeURIComponent(membership.slug)}`}
                      className="underline-offset-4 hover:underline"
                    >
                      {membership.name}
                      <span className="ml-1 text-xs text-muted-foreground">
                        {membership.role}
                      </span>
                    </Link>
                  ))}
                </span>
              ) : (
                "—"
              ),
            },
          ]}
        />
      </ConsoleSection>
      <ConsoleSection label="Passkeys" count={passkeys.length}>
        {passkeys.length === 0 ? (
          <EmptyLine label="No passkeys" />
        ) : (
          <div className="flex flex-col">
            <div className={cn(PASSKEY_ROW, "h-8 border-b")}>
              <HeadCell>Name</HeadCell>
              <HeadCell className="hidden md:block">Device</HeadCell>
              <HeadCell className="hidden md:block">Kind</HeadCell>
              <HeadCell className="text-right">Added</HeadCell>
            </div>
            <ul className="flex flex-col divide-y divide-border/60">
              {passkeys.map((passkey) => (
                <li key={passkey.id} className={TABLE_ROW}>
                  <div className={cn(PASSKEY_ROW, "min-h-9")}>
                    <span className="truncate text-[13px] font-medium text-accent-strong">
                      {passkey.name ?? "Unnamed passkey"}
                    </span>
                    <span className="hidden truncate text-xs text-muted-foreground md:block">
                      {passkey.deviceType ?? "—"}
                    </span>
                    <span className="hidden text-xs text-muted-foreground md:block">
                      {passkey.backedUp ? "Synced" : "Device-bound"}
                    </span>
                    <Age
                      value={passkey.createdAt}
                      className="text-right text-xs text-muted-foreground"
                    />
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </ConsoleSection>
    </>
  );
}
