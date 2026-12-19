"use client";

import { InlineEdit } from "@repo/console/inline-edit";
import {
  ConsoleSection,
  ConsoleTabs,
  ConsoleTitle,
  EmptyLine,
  Facts,
  MetaDot,
  ROW_LINK,
  TABLE_ROW,
} from "@repo/console/page";
import { ChoiceGroup, SettingList, SettingRow } from "@repo/console/settings";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { ChevronDown, ChevronUp, EyeOff } from "lucide-react";
import Link from "next/link";
import { Dot, HealthIcon, healthText } from "@/components/health";
import { UptimeBar } from "@/components/uptime-bar";
import {
  type IncidentRow,
  incidentDuration,
  incidentStateHealth,
  incidentStateLabels,
  type MaintenanceRow,
  maintenanceStateLabels,
  type ServiceDay,
  type ServiceRow,
  span,
} from "@/lib/admin-rows";
import { healthLabels } from "@/lib/health";
import { Ago, Moment } from "./ago";
import { ChoiceInput } from "./form";
import { incidentHref, maintenanceHref, serviceHref } from "./links";
import { LogBlock } from "./log";
import { useAdminAction } from "./use-admin-action";

export function ServiceHeader({ service }: { service: ServiceRow }) {
  const base = serviceHref(service.id);
  return (
    <>
      <ConsoleTitle
        crumbs={[{ href: "/admin/services", label: "Services" }]}
        mark={<HealthIcon status={service.status} />}
        title={service.name}
        meta={
          <>
            <span>{service.id}</span>
            <MetaDot />
            <span>{service.group}</span>
            <MetaDot />
            <span
              className={cn(
                "inline-flex items-center gap-1.5 font-sans",
                healthText[service.status],
              )}
            >
              <Dot status={service.status} />
              {healthLabels[service.status]}
            </span>
            {service.since ? (
              <>
                <MetaDot />
                <span className="font-sans">
                  since <Ago value={service.since} suffix />
                </span>
              </>
            ) : null}
            {!service.visible ? (
              <>
                <MetaDot />
                <span className="inline-flex items-center gap-1 font-sans">
                  <EyeOff className="size-3" />
                  hidden
                </span>
              </>
            ) : null}
          </>
        }
      />
      <ConsoleTabs
        tabs={[
          { href: base, label: "Overview", exact: true },
          { href: `${base}/metrics`, label: "Metrics" },
          { href: `${base}/observations`, label: "Observations" },
          { href: `${base}/settings`, label: "Settings" },
        ]}
      />
    </>
  );
}

function availability(days: ServiceDay[], window: number): string {
  const slice = days.slice(-window);
  const measured = slice.reduce((sum, day) => sum + day.measured, 0);
  if (measured === 0) return "—";
  const down = slice.reduce((sum, day) => sum + day.down, 0);
  return `${(((measured - down) / measured) * 100).toFixed(2)}%`;
}

const INCIDENT_ROW =
  "grid min-h-9 grid-cols-[minmax(0,1fr)_6.5rem_4.5rem] items-center gap-x-4 md:grid-cols-[minmax(0,1fr)_7rem_5rem_4.5rem]";

export function ServiceOverview({
  service,
  days,
  incidents,
  maintenance,
}: {
  service: ServiceRow;
  days: ServiceDay[];
  incidents: IncidentRow[];
  maintenance: MaintenanceRow[];
}) {
  const now = Date.now();
  return (
    <>
      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Facts
          items={[
            {
              label: "Status",
              value: (
                <span
                  className={cn(
                    "inline-flex items-center gap-2",
                    healthText[service.status],
                  )}
                >
                  <Dot status={service.status} />
                  {healthLabels[service.status]}
                </span>
              ),
            },
            {
              label: "Observed",
              value: service.observed ? (
                <span className={healthText[service.observed]}>
                  {healthLabels[service.observed]}
                </span>
              ) : (
                "—"
              ),
            },
            { label: "Since", value: <Ago value={service.since} suffix /> },
            {
              label: "Checked",
              value: <Ago value={service.checkedAt} suffix />,
            },
            {
              label: "Latency",
              value: (
                <span className="tabular-nums">{span(service.latencyMs)}</span>
              ),
            },
            { label: "Group", value: service.group },
            {
              label: "Description",
              value: service.description || (
                <span className="text-muted-foreground">—</span>
              ),
            },
          ]}
        />
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-3 gap-6">
            {(
              [
                ["Today", 1],
                ["30 d", 30],
                ["90 d", 90],
              ] as const
            ).map(([label, window]) => (
              <div key={label}>
                <div className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                  {label}
                </div>
                <div className="mt-1 font-calistoga text-2xl leading-none tabular-nums text-accent-strong">
                  {availability(days, window)}
                </div>
              </div>
            ))}
          </div>
          <UptimeBar days={days} label={service.name} />
          <div className="flex justify-between text-[11px] text-muted-foreground">
            <span>{days.length} days</span>
            <span>today</span>
          </div>
        </div>
      </div>

      <ConsoleSection label="Evidence" count={service.evidence.length}>
        {service.evidence.length === 0 ? (
          <EmptyLine label="—" />
        ) : (
          <LogBlock
            label="current"
            meta={<Ago value={service.checkedAt} suffix />}
          >
            {service.evidence.map((item) => (
              <div
                key={`${item.source}-${item.at}`}
                className="grid grid-cols-[minmax(0,10rem)_5.5rem_minmax(0,1fr)] gap-x-3 py-0.5"
              >
                <span className="truncate text-muted-foreground">
                  {item.source}
                </span>
                <span className={healthText[item.status]}>
                  {healthLabels[item.status]}
                </span>
                <span className="min-w-0 break-words">
                  {span(item.latencyMs)}
                  {item.detail ? ` · ${item.detail}` : ""}
                </span>
              </div>
            ))}
          </LogBlock>
        )}
      </ConsoleSection>

      <ConsoleSection
        label="Incidents"
        count={incidents.length || undefined}
        actions={
          <Link
            href={`/admin/incidents?service=${encodeURIComponent(service.id)}`}
            className="text-xs text-muted-foreground hover:text-accent-strong"
          >
            All
          </Link>
        }
      >
        {incidents.length === 0 ? (
          <EmptyLine label="—" />
        ) : (
          <ul className="flex flex-col divide-y divide-border/60">
            {incidents.map((incident) => (
              <li key={incident.id} className={TABLE_ROW}>
                <div className={INCIDENT_ROW}>
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Dot status={incidentStateHealth[incident.state]} />
                    <Link href={incidentHref(incident.id)} className={ROW_LINK}>
                      {incident.title}
                    </Link>
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {incidentStateLabels[incident.state]}
                  </span>
                  <span
                    suppressHydrationWarning
                    className="hidden text-right text-xs tabular-nums text-muted-foreground md:block"
                  >
                    {span(incidentDuration(incident, now))}
                  </span>
                  <span className="text-right text-xs text-muted-foreground">
                    <Ago value={incident.startedAt} />
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </ConsoleSection>

      {maintenance.length > 0 ? (
        <ConsoleSection label="Maintenance" count={maintenance.length}>
          <ul className="flex flex-col divide-y divide-border/60">
            {maintenance.map((window) => (
              <li key={window.id} className={TABLE_ROW}>
                <div className="grid min-h-9 grid-cols-[minmax(0,1fr)_auto_5rem] items-center gap-x-4">
                  <Link href={maintenanceHref(window.id)} className={ROW_LINK}>
                    {window.title}
                  </Link>
                  <span className="text-xs text-muted-foreground">
                    <Moment value={window.nextStartsAt} />
                  </span>
                  <span className="text-right text-xs text-muted-foreground">
                    {maintenanceStateLabels[window.state]}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </ConsoleSection>
      ) : null}
    </>
  );
}

export function ServiceSettings({
  service,
  groups,
  position,
}: {
  service: ServiceRow;
  groups: string[];
  position: { index: number; of: number };
}) {
  const { commit, run, pending } = useAdminAction();
  const override = {
    visible: service.visible ? "true" : "false",
    name: service.name === service.defaultName ? "" : service.name,
    description:
      service.description === service.defaultDescription
        ? ""
        : service.description,
    group: service.group === service.defaultGroup ? "" : service.group,
  };
  const save = (patch: Partial<typeof override>) =>
    commit("config-service", service.id, { ...override, ...patch });
  const groupOptions = [...new Set([...groups, service.defaultGroup])].map(
    (group) => ({
      value: group,
      label: group,
      hint: group === service.defaultGroup ? "default" : undefined,
    }),
  );

  return (
    <ConsoleSection label="Settings">
      <SettingList>
        <SettingRow label="Visibility">
          <ChoiceGroup
            name="visibility"
            label="Visibility"
            value={service.visible ? "shown" : "hidden"}
            disabled={pending !== null}
            options={[
              { value: "shown", label: "Shown" },
              { value: "hidden", label: "Hidden" },
            ]}
            onChange={(value) =>
              void run("config-service", service.id, {
                ...override,
                visible: value === "shown" ? "true" : "false",
              })
            }
          />
        </SettingRow>
        <SettingRow label="Name" detail={`Default ${service.defaultName}`}>
          <div className="w-72 max-w-full">
            <InlineEdit
              label="name"
              value={override.name}
              placeholder={service.defaultName}
              display={
                override.name || (
                  <span className="text-muted-foreground">
                    {service.defaultName}
                  </span>
                )
              }
              validate={(draft) =>
                draft.trim().length > 80 ? "At most 80 characters" : null
              }
              onCommit={(next) => save({ name: next.trim() })}
            />
          </div>
        </SettingRow>
        <SettingRow label="Description">
          <div className="w-72 max-w-full">
            <InlineEdit
              label="description"
              value={override.description}
              placeholder={service.defaultDescription}
              display={
                override.description || (
                  <span className="text-muted-foreground">
                    {service.defaultDescription || "—"}
                  </span>
                )
              }
              validate={(draft) =>
                draft.trim().length > 400 ? "At most 400 characters" : null
              }
              onCommit={(next) => save({ description: next.trim() })}
            />
          </div>
        </SettingRow>
        <SettingRow label="Group">
          <div className="w-72 max-w-full">
            <ChoiceInput
              value={service.group}
              options={groupOptions}
              disabled={pending !== null}
              onChange={(group) =>
                void run("config-service", service.id, {
                  ...override,
                  group: group === service.defaultGroup ? "" : group,
                })
              }
            />
          </div>
        </SettingRow>
        <SettingRow
          label="Position"
          detail={`${position.index + 1} of ${position.of} in ${service.group}`}
        >
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Move up"
              disabled={position.index === 0 || pending !== null}
              onClick={() =>
                void run("config-service-move", service.id, { direction: "up" })
              }
            >
              <ChevronUp />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Move down"
              disabled={position.index >= position.of - 1 || pending !== null}
              onClick={() =>
                void run("config-service-move", service.id, {
                  direction: "down",
                })
              }
            >
              <ChevronDown />
            </Button>
          </div>
        </SettingRow>
      </SettingList>
    </ConsoleSection>
  );
}
