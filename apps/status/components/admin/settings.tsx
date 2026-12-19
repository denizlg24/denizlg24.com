"use client";

import { ConsoleSection } from "@repo/console/page";
import { ChoiceGroup, SettingList, SettingRow } from "@repo/console/settings";
import { TypedConfirm } from "@repo/console/typed-confirm";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { ChevronDown, ChevronUp, Loader2, Plus, X } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";
import { Dot } from "@/components/health";
import type { HistoryCounts, ServiceRow } from "@/lib/admin-rows";
import { INPUT } from "./form";
import { serviceHref } from "./links";
import { useAdminAction } from "./use-admin-action";

function move<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
}

export function GroupsSettings({
  groups,
  fixed,
  services,
}: {
  groups: string[];
  fixed: string[];
  services: ServiceRow[];
}) {
  const { run, pending } = useAdminAction();
  const inputId = useId();
  const [draft, setDraft] = useState("");
  const busy = pending !== null;
  const save = (next: string[]) => run("config-groups", "", { groups: next });
  const issue = !draft.trim()
    ? null
    : groups.includes(draft.trim())
      ? "Exists"
      : draft.trim().length > 60
        ? "At most 60 characters"
        : null;
  const known = new Set(groups);
  const stray = [...new Set(services.map((service) => service.group))].filter(
    (group) => !known.has(group),
  );

  return (
    <ConsoleSection label="Groups" count={groups.length}>
      <ol className="flex flex-col divide-y divide-border/60 border-y border-border/60">
        {[...groups, ...stray].map((group, index) => {
          const members = services.filter((service) => service.group === group);
          const ordered = index < groups.length;
          return (
            <li key={group} className="flex flex-col gap-1 py-3">
              <div className="flex items-center gap-2">
                <span className="w-5 text-right text-[11px] tabular-nums text-muted-foreground">
                  {ordered ? index + 1 : "—"}
                </span>
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-accent-strong">
                  {group}
                </span>
                <span className="text-xs tabular-nums text-muted-foreground">
                  {members.length}
                </span>
                {ordered ? (
                  <span className="flex items-center">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Move ${group} up`}
                      disabled={busy || index === 0}
                      onClick={() => void save(move(groups, index, index - 1))}
                    >
                      <ChevronUp />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Move ${group} down`}
                      disabled={busy || index === groups.length - 1}
                      onClick={() => void save(move(groups, index, index + 1))}
                    >
                      <ChevronDown />
                    </Button>
                    {fixed.includes(group) ? (
                      <span aria-hidden className="size-7" />
                    ) : (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Remove ${group}`}
                        title={members.length > 0 ? "In use" : undefined}
                        disabled={busy || members.length > 0}
                        onClick={() =>
                          void save(groups.filter((entry) => entry !== group))
                        }
                      >
                        <X />
                      </Button>
                    )}
                  </span>
                ) : null}
              </div>
              {members.length > 0 ? (
                <ol className="flex flex-col pl-7">
                  {members.map((service, position) => (
                    <li
                      key={service.id}
                      className="group/row flex h-7 items-center gap-2 rounded-md px-1 hover:bg-surface/60"
                    >
                      <Dot status={service.status} />
                      <Link
                        href={serviceHref(service.id, "settings")}
                        className={cn(
                          "min-w-0 flex-1 truncate text-[13px] hover:text-accent-strong",
                          service.visible
                            ? "text-foreground"
                            : "text-muted-foreground line-through",
                        )}
                      >
                        {service.name}
                      </Link>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Move ${service.name} up`}
                        disabled={busy || position === 0}
                        onClick={() =>
                          void run("config-service-move", service.id, {
                            direction: "up",
                          })
                        }
                      >
                        <ChevronUp />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Move ${service.name} down`}
                        disabled={busy || position === members.length - 1}
                        onClick={() =>
                          void run("config-service-move", service.id, {
                            direction: "down",
                          })
                        }
                      >
                        <ChevronDown />
                      </Button>
                    </li>
                  ))}
                </ol>
              ) : null}
            </li>
          );
        })}
      </ol>
      <form
        className="flex flex-col gap-1"
        onSubmit={async (event) => {
          event.preventDefault();
          const name = draft.trim();
          if (!name || issue) return;
          const result = await save([...groups, name]);
          if (result.ok) setDraft("");
        }}
      >
        <div className="flex items-center gap-2">
          <label htmlFor={inputId} className="sr-only">
            New group
          </label>
          <input
            id={inputId}
            value={draft}
            maxLength={60}
            autoComplete="off"
            placeholder="New group"
            aria-invalid={issue !== null || undefined}
            onChange={(event) => setDraft(event.target.value)}
            className={cn(INPUT, "w-64")}
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={busy || !draft.trim() || issue !== null}
          >
            {pending === "config-groups" ? (
              <Loader2 className="animate-spin" />
            ) : (
              <Plus />
            )}
            Add
          </Button>
        </div>
        {issue ? (
          <p role="alert" className="text-xs text-status-critical">
            {issue}
          </p>
        ) : null}
      </form>
    </ConsoleSection>
  );
}

type Scope = "history" | "history-and-incidents";

export function DangerZone({
  counts,
  phrase,
}: {
  counts: HistoryCounts;
  phrase: string;
}) {
  const { run, pending } = useAdminAction();
  const [scope, setScope] = useState<Scope>("history");
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const history = counts.samples + counts.daily + counts.timings;
  const total =
    history +
    (scope === "history-and-incidents"
      ? counts.incidents + counts.maintenance
      : 0);

  return (
    <ConsoleSection label="Danger zone">
      <SettingList>
        <SettingRow
          label="Reset history"
          detail={`${total.toLocaleString()} records`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <ChoiceGroup
              name="scope"
              label="Scope"
              value={scope}
              onChange={setScope}
              options={[
                { value: "history", label: "Uptime" },
                {
                  value: "history-and-incidents",
                  label: "Uptime, incidents, maintenance",
                },
              ]}
            />
            <Button
              size="sm"
              variant="outline"
              className="border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive"
              onClick={() => {
                setError(null);
                setOpen(true);
              }}
            >
              Reset
            </Button>
          </div>
        </SettingRow>
      </SettingList>
      <TypedConfirm
        open={open}
        onOpenChange={setOpen}
        title="Reset history"
        keyword={phrase}
        actionLabel="Reset"
        pending={pending === "history-reset"}
        error={error}
        onConfirm={async () => {
          const result = await run(
            "history-reset",
            "",
            { scope, confirm: phrase },
            { toast: true },
          );
          if (result.ok) setOpen(false);
          else setError(result.message);
        }}
      >
        <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-xs">
          {(
            [
              ["Samples", counts.samples],
              ["Daily rollups", counts.daily],
              ["Response timings", counts.timings],
              ...(scope === "history-and-incidents"
                ? ([
                    ["Incidents", counts.incidents],
                    ["Maintenance windows", counts.maintenance],
                  ] as const)
                : []),
            ] as const
          ).map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="text-right tabular-nums text-accent-strong">
                {value.toLocaleString()}
              </dd>
            </div>
          ))}
        </dl>
      </TypedConfirm>
    </ConsoleSection>
  );
}
