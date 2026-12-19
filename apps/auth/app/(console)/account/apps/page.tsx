"use client";

import { usePoll } from "@repo/cloud-ui/use-poll";
import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsolePage,
  ConsoleTitle,
  EmptyLine,
  LoadFailure,
  ROW_CONTROL,
  TABLE_ROW,
} from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import { useUrlState } from "@repo/console/use-url-state";
import type { ConnectedApp } from "@repo/schemas/cloud";
import { cn } from "@repo/ui/utils";
import { toast } from "sonner";
import { InlineConfirm } from "@/components/inline-confirm";
import { Age, AppLogo, HeadCell, TableSkeleton } from "@/components/parts";
import { hostOf } from "@/lib/format";
import { accountApi } from "@/lib/tenants-api";

const ROW =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_4.5rem_4.5rem_10rem]";

/** What each scope lets an app see or do, in a word or two. */
const SCOPE_NOUNS: Record<string, string> = {
  profile: "Name",
  email: "Email",
  offline_access: "Stays signed in",
  superuser: "Full access",
};

function appName(app: ConnectedApp): string {
  return app.tenant?.name ?? app.name ?? "Unnamed app";
}

function accessSummary(scopes: string[]): string {
  const nouns = scopes
    .filter((scope) => scope !== "openid")
    .map((scope) => SCOPE_NOUNS[scope] ?? scope);
  return nouns.length > 0 ? nouns.join(", ") : "Who you are";
}

export default function ConnectedAppsPage() {
  const { data, error, reload } = usePoll(accountApi.connectedApps, null);
  const url = useUrlState();
  const query = url.get("q");
  const all = data ?? [];
  const shown = all.filter((app) =>
    matchesQuery(query, [appName(app), app.name, app.uri, app.clientId]),
  );

  return (
    <ConsolePage width="narrow" className="gap-6">
      <ConsoleTitle
        title="Connected apps"
        meta={data ? <span>{all.length} can use this account</span> : null}
      />
      {error && !data ? (
        <LoadFailure error={error} onRetry={() => void reload()} />
      ) : !data ? (
        <TableSkeleton
          row={ROW}
          columns={[
            "hidden md:block w-20",
            "hidden md:block w-8",
            "hidden md:block w-8",
            "ml-auto w-20",
          ]}
          rows={3}
        />
      ) : all.length === 0 ? (
        <EmptyLine label="No app can use your account. Apps you allow in when signing in show up here." />
      ) : (
        <>
          {all.length > 8 ? (
            <FilterBar
              primary
              query={query}
              onQueryChange={(value) => url.set({ q: value })}
              placeholder="Search apps"
              shown={shown.length}
              total={all.length}
            />
          ) : null}
          <div className="flex flex-col">
            <div className={cn(ROW, "h-8 border-b")}>
              <HeadCell>App</HeadCell>
              <HeadCell className="hidden md:block">Can see</HeadCell>
              <HeadCell className="hidden text-right md:block">Used</HeadCell>
              <HeadCell className="hidden text-right md:block">
                Allowed
              </HeadCell>
              <span />
            </div>
            <ul className="flex flex-col divide-y divide-border/60">
              {shown.map((app) => {
                const name = appName(app);
                const client =
                  app.tenant && app.name && app.name !== app.tenant.name
                    ? app.name
                    : null;
                return (
                  <li key={app.clientId} className={TABLE_ROW}>
                    <div className={cn(ROW, "min-h-11 py-1.5 md:py-0")}>
                      <span className="flex min-w-0 items-center gap-2.5">
                        <AppLogo
                          name={name}
                          logoUrl={app.tenant?.logoUrl ?? null}
                        />
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate text-[13px] font-medium text-accent-strong">
                            {name}
                          </span>
                          {client || app.uri ? (
                            <span className="truncate text-xs text-muted-foreground">
                              {client}
                              {client && app.uri ? " · " : null}
                              {app.uri ? (
                                <span className="font-mono">
                                  {hostOf(app.uri)}
                                </span>
                              ) : null}
                            </span>
                          ) : null}
                        </span>
                      </span>
                      <span className="hidden truncate text-xs text-muted-foreground md:block">
                        {accessSummary(app.scopes)}
                      </span>
                      <Age
                        value={app.lastIssuedAt}
                        empty="not yet"
                        className="hidden text-right text-xs text-muted-foreground md:block"
                      />
                      <Age
                        value={app.grantedAt}
                        className="hidden text-right text-xs text-muted-foreground md:block"
                      />
                      <span className={cn(ROW_CONTROL, "flex justify-end")}>
                        <InlineConfirm
                          label="Remove access"
                          confirmLabel="Remove"
                          prompt="Signs it out now"
                          onConfirm={async () => {
                            await accountApi.removeConnectedApp(app.clientId);
                            toast.success(
                              `${name} can no longer use your account`,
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
        </>
      )}
    </ConsolePage>
  );
}
