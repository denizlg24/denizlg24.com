"use client";

import {
  ConsoleSection,
  EmptyLine,
  ROW_CONTROL,
  ROW_LINK,
  TABLE_ROW,
} from "@repo/console/page";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { toast } from "sonner";
import { InlineConfirm } from "@/components/inline-confirm";
import { Age, HeadCell } from "@/components/parts";
import { useUserDetail } from "@/components/record-context";
import { directoryApi } from "@/lib/directory-api";

const ROW =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1.2fr)_4rem_4.5rem_5rem_8.5rem]";
const MEMBER_ROW = "grid grid-cols-[minmax(0,1fr)_6rem] items-center gap-x-4";

export default function UserApps() {
  const { detail, reload } = useUserDetail();
  const grants = [...detail.grants].sort(
    (a, b) =>
      (Date.parse(b.lastIssuedAt ?? "") || 0) -
      (Date.parse(a.lastIssuedAt ?? "") || 0),
  );

  return (
    <>
      <ConsoleSection label="Grants" count={grants.length}>
        {grants.length === 0 ? (
          <EmptyLine label="No app holds a grant" />
        ) : (
          <div className="flex flex-col">
            <div className={cn(ROW, "h-8 border-b")}>
              <HeadCell>App</HeadCell>
              <HeadCell className="hidden md:block">Client</HeadCell>
              <HeadCell className="hidden text-right md:block">Tokens</HeadCell>
              <HeadCell className="hidden text-right md:block">Issued</HeadCell>
              <HeadCell className="hidden md:block">Consent</HeadCell>
              <span />
            </div>
            <ul className="flex flex-col divide-y divide-border/60">
              {grants.map((grant) => {
                const app = grant.app ?? grant.clientName ?? grant.clientId;
                return (
                  <li key={grant.clientId} className={TABLE_ROW}>
                    <div className={cn(ROW, "min-h-10 py-1.5 md:py-0")}>
                      <span className="flex min-w-0 flex-col">
                        {grant.app ? (
                          <span className="truncate text-[13px] font-medium text-accent-strong">
                            {app}
                          </span>
                        ) : (
                          <Link
                            href={`/clients/${encodeURIComponent(grant.clientId)}`}
                            className={ROW_LINK}
                          >
                            {app}
                          </Link>
                        )}
                        <span className="truncate text-xs text-muted-foreground md:hidden">
                          {grant.activeTokens} tokens ·{" "}
                          <Age value={grant.lastIssuedAt} empty="never" />
                        </span>
                      </span>
                      <span className="hidden min-w-0 flex-col md:flex">
                        <span className="truncate text-[13px] text-foreground">
                          {grant.clientName ?? "—"}
                        </span>
                        <span className="truncate font-mono text-[11px] text-muted-foreground">
                          {grant.clientId}
                        </span>
                      </span>
                      <span className="hidden text-right text-[13px] tabular-nums md:block">
                        {grant.activeTokens}
                      </span>
                      <Age
                        value={grant.lastIssuedAt}
                        empty="never"
                        className="hidden text-right text-xs text-muted-foreground md:block"
                      />
                      <span className="hidden text-xs text-muted-foreground md:block">
                        {grant.consented ? "Consented" : "Trusted"}
                      </span>
                      <span className={cn(ROW_CONTROL, "flex justify-end")}>
                        <InlineConfirm
                          label="Revoke"
                          onConfirm={async () => {
                            const result = await directoryApi.revokeGrant(
                              detail.user.id,
                              grant.clientId,
                            );
                            toast.success(
                              `${app} revoked · ${result.revoked} ${result.revoked === 1 ? "token" : "tokens"}`,
                            );
                            await reload();
                          }}
                        />
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </ConsoleSection>
      <ConsoleSection label="Memberships" count={detail.memberships.length}>
        {detail.memberships.length === 0 ? (
          <EmptyLine label="Manages no apps" />
        ) : (
          <ul className="flex flex-col divide-y divide-border/60 border-t">
            {detail.memberships.map((membership) => (
              <li key={membership.slug} className={TABLE_ROW}>
                <div className={cn(MEMBER_ROW, "min-h-9")}>
                  <Link
                    href={`/apps/${encodeURIComponent(membership.slug)}/members`}
                    className={ROW_LINK}
                  >
                    {membership.name}
                  </Link>
                  <span className="text-right text-xs text-muted-foreground">
                    {membership.role}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </ConsoleSection>
    </>
  );
}
