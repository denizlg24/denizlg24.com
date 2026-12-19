"use client";

import { FilterBar } from "@repo/console/filter-bar";
import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  EmptyLine,
  MetaDot,
  ROW_LINK,
  TABLE_ROW,
} from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import { ChoiceGroup } from "@repo/console/settings";
import {
  formatSort,
  parseSort,
  type SortState,
  sortRows,
  toggleSort,
} from "@repo/console/sort";
import { SortHeader } from "@repo/console/sort-header";
import { useUrlState } from "@repo/console/use-url-state";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { CalendarPlus, Loader2, Repeat } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Dot, healthText } from "@/components/health";
import {
  type MaintenanceRow,
  type MaintenanceState,
  maintenanceStateHealth,
  maintenanceStateLabels,
  type ServiceRow,
  span,
  utcInput,
} from "@/lib/admin-rows";
import { Ago, Moment } from "./ago";
import { FieldRow, ServicePicker, TextArea, TextInput } from "./form";
import { maintenanceHref } from "./links";
import { useAdminAction } from "./use-admin-action";

const STATES: readonly MaintenanceState[] = [
  "active",
  "upcoming",
  "past",
  "cancelled",
];
const SORT_KEYS = ["title", "state", "starts", "length"] as const;
type SortKey = (typeof SORT_KEYS)[number];
const DEFAULT_SORT: SortState<SortKey> = { key: "state", desc: false };
const ROW =
  "grid min-h-10 grid-cols-[minmax(0,1fr)_5.5rem_5rem] items-center gap-x-4 md:grid-cols-[minmax(0,1.8fr)_6rem_11rem_5rem_4rem]";

function windowLength(window: MaintenanceRow): number {
  return Date.parse(window.endsAt) - Date.parse(window.startsAt);
}

export function MaintenanceView({
  windows,
  services,
}: {
  windows: MaintenanceRow[];
  services: ServiceRow[];
}) {
  const url = useUrlState();
  const query = url.get("q");
  const states = url.getAll("state");
  const serviceIds = url.getAll("service");
  const sort = parseSort(url.get("sort"), SORT_KEYS, DEFAULT_SORT);
  const name = (id: string) =>
    services.find((service) => service.id === id)?.name ?? id;

  const filtered = windows.filter(
    (window) =>
      (states.length === 0 || states.includes(window.state)) &&
      (serviceIds.length === 0 ||
        serviceIds.some((id) => window.serviceIds.includes(id))) &&
      matchesQuery(query, [
        window.title,
        window.description,
        window.author,
        ...window.serviceIds.map(name),
      ]),
  );
  const sorted = sortRows(filtered, sort, (window, key) => {
    switch (key) {
      case "title":
        return window.title;
      case "state":
        return (
          STATES.indexOf(window.state) * 1e13 +
          (window.state === "past" || window.state === "cancelled"
            ? 1e13 - Date.parse(window.nextStartsAt)
            : Date.parse(window.nextStartsAt))
        );
      case "starts":
        return Date.parse(window.nextStartsAt);
      case "length":
        return windowLength(window);
    }
  });
  const onSort = (column: SortKey) =>
    url.set({ sort: formatSort(toggleSort(sort, column, ["length"])) });
  const seenServices = [
    ...new Set(windows.flatMap((window) => window.serviceIds)),
  ];

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Maintenance"
        meta={
          <>
            <span>
              {windows.filter((window) => window.state === "active").length}{" "}
              active
            </span>
            <span>
              · {windows.filter((window) => window.state === "upcoming").length}{" "}
              upcoming
            </span>
          </>
        }
        actions={
          <Button asChild size="sm">
            <Link href="/admin/maintenance/new">
              <CalendarPlus />
              Schedule
            </Link>
          </Button>
        }
      />
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search maintenance"
        shown={filtered.length}
        total={windows.length}
        facets={[
          {
            key: "state",
            label: "State",
            options: STATES.map((state) => ({
              value: state,
              label: maintenanceStateLabels[state],
              icon: <Dot status={maintenanceStateHealth[state]} />,
              hint: windows.filter((window) => window.state === state).length,
            })),
            selected: states,
            onChange: (value) => url.set({ state: value }),
          },
          {
            key: "service",
            label: "Service",
            options: seenServices.map((id) => ({
              value: id,
              label: name(id),
              keywords: [id],
              hint: windows.filter((window) => window.serviceIds.includes(id))
                .length,
            })),
            selected: serviceIds,
            onChange: (value) => url.set({ service: value }),
          },
        ]}
      />
      {filtered.length === 0 ? (
        <EmptyLine
          label={windows.length === 0 ? "No windows" : "No matches"}
          action={
            windows.length === 0 ? (
              <Link
                href="/admin/maintenance/new"
                className="text-xs text-muted-foreground hover:text-accent-strong"
              >
                Schedule
              </Link>
            ) : undefined
          }
        />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "h-8 min-h-0 border-b")}>
            <SortHeader column="title" sort={sort} onSort={onSort}>
              Window
            </SortHeader>
            <SortHeader column="state" sort={sort} onSort={onSort}>
              State
            </SortHeader>
            <SortHeader
              column="starts"
              sort={sort}
              onSort={onSort}
              className="hidden md:inline-flex"
            >
              Starts
            </SortHeader>
            <SortHeader
              column="length"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Length
            </SortHeader>
            <span className="text-right text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
              When
            </span>
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {sorted.map((window) => (
              <li key={window.id} className={TABLE_ROW}>
                <div className={cn(ROW, "py-1.5")}>
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Dot status={maintenanceStateHealth[window.state]} />
                    <span className="flex min-w-0 flex-col">
                      <span className="flex min-w-0 items-center gap-2">
                        <Link
                          href={maintenanceHref(window.id)}
                          className={ROW_LINK}
                        >
                          {window.title}
                        </Link>
                        {window.repeat === "weekly" ? (
                          <Repeat
                            aria-label="Weekly"
                            className="size-3 shrink-0 text-muted-foreground"
                          />
                        ) : null}
                      </span>
                      <span className="truncate text-xs text-muted-foreground">
                        {window.serviceIds.map(name).join(", ")}
                      </span>
                    </span>
                  </span>
                  <span
                    className={cn(
                      "text-[13px]",
                      window.state === "active"
                        ? healthText.degraded
                        : window.state === "upcoming"
                          ? healthText.maintenance
                          : "text-muted-foreground",
                    )}
                  >
                    {maintenanceStateLabels[window.state]}
                  </span>
                  <span className="hidden text-xs text-muted-foreground md:block">
                    <Moment value={window.nextStartsAt} />
                  </span>
                  <span className="hidden text-right text-xs tabular-nums text-muted-foreground md:block">
                    {span(windowLength(window))}
                  </span>
                  <span className="text-right text-xs text-muted-foreground">
                    <Ago value={window.nextStartsAt} />
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </ConsolePage>
  );
}

type Draft = {
  title: string;
  description: string;
  serviceIds: string[];
  startsAt: string;
  endsAt: string;
  repeat: "once" | "weekly";
};

function draftOf(window: MaintenanceRow | null): Draft {
  if (!window) {
    const start = new Date(Math.ceil(Date.now() / 3600_000) * 3600_000);
    return {
      title: "",
      description: "",
      serviceIds: [],
      startsAt: utcInput(start.toISOString()),
      endsAt: utcInput(new Date(start.getTime() + 3600_000).toISOString()),
      repeat: "once",
    };
  }
  return {
    title: window.title,
    description: window.description,
    serviceIds: window.serviceIds,
    startsAt: utcInput(window.startsAt),
    endsAt: utcInput(window.endsAt),
    repeat: window.repeat === "weekly" ? "weekly" : "once",
  };
}

function issuesOf(draft: Draft) {
  const starts = Date.parse(`${draft.startsAt}:00Z`);
  const ends = Date.parse(`${draft.endsAt}:00Z`);
  return {
    title: !draft.title.trim()
      ? "Required"
      : draft.title.length > 160
        ? "At most 160 characters"
        : null,
    description: !draft.description.trim() ? "Required" : null,
    serviceIds: draft.serviceIds.length === 0 ? "Choose at least one" : null,
    startsAt: Number.isNaN(starts) ? "Required" : null,
    endsAt: Number.isNaN(ends)
      ? "Required"
      : ends <= starts
        ? "Must end after it starts"
        : draft.repeat === "weekly" && ends - starts >= 7 * 86400_000
          ? "Weekly windows are shorter than a week"
          : null,
  };
}

function MaintenanceForm({
  window,
  services,
  onSaved,
}: {
  window: MaintenanceRow | null;
  services: ServiceRow[];
  onSaved?: (id: string) => void;
}) {
  const { run, pending } = useAdminAction();
  const ids = {
    title: useId(),
    description: useId(),
    services: useId(),
    starts: useId(),
    ends: useId(),
  };
  const initial = draftOf(window);
  const [draft, setDraft] = useState(initial);
  const [touched, setTouched] = useState(false);
  const issues = issuesOf(draft);
  const valid = Object.values(issues).every((issue) => issue === null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));
  const show = (key: keyof typeof issues) => (touched ? issues[key] : null);
  const cancelled = window?.state === "cancelled";

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={async (event) => {
        event.preventDefault();
        setTouched(true);
        if (!valid) return;
        const result = await run("maintenance-save", window?.id ?? "", {
          title: draft.title,
          description: draft.description,
          serviceIds: draft.serviceIds,
          startsAt: draft.startsAt,
          endsAt: draft.endsAt,
          repeat: draft.repeat === "weekly" ? "weekly" : "none",
        });
        if (result.ok && result.id) onSaved?.(result.id);
      }}
    >
      <FieldRow label="Title" htmlFor={ids.title} issue={show("title")}>
        <TextInput
          id={ids.title}
          autoFocus={!window}
          value={draft.title}
          maxLength={160}
          invalid={!!show("title")}
          onChange={(event) => set("title", event.target.value)}
        />
      </FieldRow>
      <FieldRow
        label="Impact"
        htmlFor={ids.description}
        issue={show("description")}
        note="Public"
      >
        <TextArea
          id={ids.description}
          rows={3}
          maxLength={4000}
          value={draft.description}
          invalid={!!show("description")}
          onChange={(event) => set("description", event.target.value)}
        />
      </FieldRow>
      <FieldRow
        label="Services"
        htmlFor={ids.services}
        issue={show("serviceIds")}
      >
        <ServicePicker
          id={ids.services}
          services={services}
          value={draft.serviceIds}
          invalid={!!show("serviceIds")}
          onChange={(value) => set("serviceIds", value)}
        />
      </FieldRow>
      <FieldRow
        label="Starts UTC"
        htmlFor={ids.starts}
        issue={show("startsAt")}
      >
        <TextInput
          id={ids.starts}
          type="datetime-local"
          value={draft.startsAt}
          invalid={!!show("startsAt")}
          onChange={(event) => set("startsAt", event.target.value)}
          className="w-56"
        />
      </FieldRow>
      <FieldRow label="Ends UTC" htmlFor={ids.ends} issue={show("endsAt")}>
        <TextInput
          id={ids.ends}
          type="datetime-local"
          value={draft.endsAt}
          invalid={!!show("endsAt")}
          onChange={(event) => set("endsAt", event.target.value)}
          className="w-56"
        />
      </FieldRow>
      <FieldRow label="Repeats">
        <ChoiceGroup
          name="repeat"
          label="Repeats"
          value={draft.repeat}
          onChange={(value) => set("repeat", value)}
          options={[
            { value: "once", label: "Once" },
            { value: "weekly", label: "Weekly" },
          ]}
        />
      </FieldRow>
      <div className="flex items-center gap-2 border-t pt-5 sm:pl-[calc(8.5rem+1.5rem)]">
        <Button
          type="submit"
          variant={window ? "outline" : "default"}
          disabled={pending !== null || (!!window && !dirty && !cancelled)}
        >
          {pending === "maintenance-save" ? (
            <Loader2 className="animate-spin" />
          ) : null}
          {!window ? "Schedule" : cancelled ? "Reinstate" : "Save"}
        </Button>
        {window ? (
          dirty ? (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setDraft(initial);
                setTouched(false);
              }}
            >
              Discard
            </Button>
          ) : null
        ) : (
          <Button asChild variant="ghost">
            <Link href="/admin/maintenance">Cancel</Link>
          </Button>
        )}
      </div>
    </form>
  );
}

export function NewMaintenance({ services }: { services: ServiceRow[] }) {
  const router = useRouter();
  return (
    <ConsolePage width="narrow" className="gap-8">
      <ConsoleTitle
        crumbs={[{ href: "/admin/maintenance", label: "Maintenance" }]}
        title="Schedule maintenance"
      />
      <MaintenanceForm
        window={null}
        services={services}
        onSaved={(id) => router.push(maintenanceHref(id))}
      />
    </ConsolePage>
  );
}

export function MaintenanceRecord({
  window,
  services,
}: {
  window: MaintenanceRow;
  services: ServiceRow[];
}) {
  const { run, pending } = useAdminAction();
  const health = maintenanceStateHealth[window.state];
  return (
    <ConsolePage width="narrow" className="gap-10">
      <ConsoleTitle
        crumbs={[{ href: "/admin/maintenance", label: "Maintenance" }]}
        title={window.title}
        meta={
          <>
            <span
              className={cn(
                "inline-flex items-center gap-1.5 font-sans",
                window.state === "active"
                  ? healthText.degraded
                  : window.state === "upcoming"
                    ? healthText.maintenance
                    : "text-muted-foreground",
              )}
            >
              <Dot status={health} />
              {maintenanceStateLabels[window.state]}
            </span>
            <MetaDot />
            <Moment value={window.nextStartsAt} className="font-sans" />
            <MetaDot />
            <span>{span(windowLength(window))}</span>
            {window.repeat === "weekly" ? (
              <>
                <MetaDot />
                <span className="font-sans">weekly</span>
              </>
            ) : null}
            <MetaDot />
            <span className="font-sans">{window.author}</span>
          </>
        }
        actions={
          window.state === "cancelled" ? null : (
            <Button
              size="sm"
              variant="outline"
              disabled={pending !== null}
              onClick={() => void run("maintenance-cancel", window.id)}
            >
              {pending === "maintenance-cancel" ? (
                <Loader2 className="animate-spin" />
              ) : null}
              Cancel window
            </Button>
          )
        }
      >
        {window.cancelledAt ? (
          <p className="text-xs text-muted-foreground">
            Cancelled <Ago value={window.cancelledAt} suffix />
          </p>
        ) : null}
      </ConsoleTitle>
      <ConsoleSection label="Window">
        <MaintenanceForm
          key={`${window.id}:${window.startsAt}:${window.endsAt}:${window.title}:${window.cancelledAt}`}
          window={window}
          services={services}
        />
      </ConsoleSection>
    </ConsolePage>
  );
}
