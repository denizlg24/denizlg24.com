"use client";

import { Combobox } from "@repo/console/combobox";
import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  EmptyLine,
  Facts,
  MetaDot,
  ROW_CONTROL,
} from "@repo/console/page";
import { ChoiceGroup } from "@repo/console/settings";
import { Button } from "@repo/ui/button";
import { CopyButton } from "@repo/ui/copy-button";
import { cn } from "@repo/ui/utils";
import { ArrowUpRight, Check, Loader2, Pencil } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Dot, healthText } from "@/components/health";
import {
  type IncidentDetail,
  incidentDuration,
  incidentSourceLabels,
  incidentStateHealth,
  incidentStateLabels,
  phaseLabels,
  type ServiceRow,
  span,
} from "@/lib/admin-rows";
import { healthLabels } from "@/lib/health";
import type { Update } from "@/lib/model";
import { Ago } from "./ago";
import { Clamp } from "./clamp";
import {
  FieldRow,
  ServicePicker,
  serviceOptions,
  TextArea,
  TextInput,
} from "./form";
import { verdictTone } from "./incidents";
import { serviceHref } from "./links";
import { LogBlock } from "./log";
import { useAdminAction } from "./use-admin-action";

function ServicesEditor({
  incident,
  services,
}: {
  incident: IncidentDetail;
  services: ServiceRow[];
}) {
  const { run, pending } = useAdminAction();
  const [draft, setDraft] = useState<string[] | null>(null);
  const value = draft ?? incident.serviceIds;
  const changed =
    draft !== null &&
    (draft.length !== incident.serviceIds.length ||
      draft.some((id) => !incident.serviceIds.includes(id)));
  const name = (id: string) =>
    services.find((service) => service.id === id)?.name ?? id;

  const shown = draft ?? incident.serviceIds;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        {shown.length === 0 ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          shown.map((id) => (
            <Link
              key={id}
              href={serviceHref(id)}
              className={cn(
                "hover:text-accent-strong hover:underline",
                changed &&
                  !incident.serviceIds.includes(id) &&
                  "text-status-info",
              )}
            >
              {name(id)}
            </Link>
          ))
        )}
        <Combobox
          multiple
          options={serviceOptions(services)}
          value={value}
          onChange={setDraft}
          placeholder="Search services"
          trigger={
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Edit services"
              disabled={pending !== null}
              className={ROW_CONTROL}
            >
              <Pencil />
            </Button>
          }
        />
      </div>
      {changed ? (
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            disabled={pending !== null || value.length === 0}
            onClick={async () => {
              const result = await run("incident-edit", incident.id, {
                title: incident.title,
                serviceIds: value,
              });
              if (result.ok) setDraft(null);
            }}
          >
            {pending ? <Loader2 className="animate-spin" /> : <Check />}
            Save
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
            Cancel
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function TitleEdit({
  value,
  onCommit,
}: {
  value: string;
  onCommit: (next: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const issue =
    draft === null
      ? null
      : !draft.trim()
        ? "Required"
        : draft.length > 160
          ? "At most 160 characters"
          : null;

  if (draft === null)
    return (
      <button
        type="button"
        aria-label="Edit title"
        onClick={() => {
          setFailure(null);
          setDraft(value);
        }}
        className="-mx-1.5 rounded-md px-1.5 text-left transition-colors hover:bg-surface/70 focus-visible:bg-surface focus-visible:outline-none"
      >
        {value}
      </button>
    );

  const commit = async () => {
    if (issue || pending) return;
    if (draft.trim() === value) {
      setDraft(null);
      return;
    }
    setPending(true);
    setFailure(null);
    try {
      await onCommit(draft.trim());
      setDraft(null);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Request failed");
    } finally {
      setPending(false);
    }
  };

  return (
    <span className="flex flex-col gap-1">
      <input
        ref={(node) => node?.focus()}
        aria-label="Title"
        value={draft}
        maxLength={160}
        disabled={pending}
        aria-invalid={issue !== null || failure !== null}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void commit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setDraft(null);
          }
        }}
        className="-mx-1.5 w-full rounded-md border border-border bg-background px-1.5 font-calistoga text-3xl leading-tight text-accent-strong outline-none focus:border-ring/60 aria-invalid:border-status-critical/70"
      />
      {issue || failure ? (
        <span role="alert" className="font-sans text-xs text-status-critical">
          {issue ?? failure}
        </span>
      ) : null}
    </span>
  );
}

function CauseEdit({ incident }: { incident: IncidentDetail }) {
  const { run, pending } = useAdminAction();
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null)
    return (
      <div className="flex min-w-0 items-start gap-1">
        <div className="min-w-0 flex-1">
          {incident.cause ? (
            <Clamp text={incident.cause} />
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Edit cause"
          onClick={() => setDraft(incident.cause)}
        >
          <Pencil />
        </Button>
      </div>
    );
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!draft.trim()) return;
        const result = await run("incident-edit", incident.id, {
          title: incident.title,
          serviceIds: incident.serviceIds,
          cause: draft.trim(),
        });
        if (result.ok) setDraft(null);
      }}
    >
      <TextArea
        aria-label="Cause"
        autoFocus
        rows={5}
        maxLength={4000}
        value={draft}
        className="text-xs"
        onChange={(event) => setDraft(event.target.value)}
      />
      <div className="flex items-center gap-1.5">
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={pending !== null || !draft.trim()}
        >
          {pending ? <Loader2 className="animate-spin" /> : <Check />}
          Save
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setDraft(null)}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

function Composer({ incident }: { incident: IncidentDetail }) {
  const { run, pending } = useAdminAction();
  const textId = useId();
  const resolved = incident.state === "resolved";
  const [visibility, setVisibility] = useState<Update["visibility"]>("private");
  const [state, setState] = useState<Update["state"]>(
    resolved
      ? "resolved"
      : incident.phase === "resolved"
        ? "monitoring"
        : incident.phase,
  );
  const [text, setText] = useState("");
  const phases: Update["state"][] = resolved
    ? ["investigating", "identified", "monitoring", "resolved"]
    : ["investigating", "identified", "monitoring"];

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!text.trim()) return;
        const result = await run("incident-update", incident.id, {
          text,
          visibility,
          state,
        });
        if (result.ok) setText("");
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <ChoiceGroup
          name="visibility"
          label="Visibility"
          value={visibility}
          onChange={setVisibility}
          options={[
            { value: "private", label: "Private" },
            { value: "public", label: "Public" },
          ]}
        />
        <ChoiceGroup
          name="phase"
          label="State"
          value={state}
          onChange={setState}
          options={phases.map((phase) => ({
            value: phase,
            label: phaseLabels[phase],
          }))}
        />
      </div>
      <label htmlFor={textId} className="sr-only">
        Update
      </label>
      <TextArea
        id={textId}
        rows={3}
        maxLength={4000}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }}
        placeholder={visibility === "public" ? "Public update" : "Private note"}
      />
      <div className="flex items-center gap-3">
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={pending !== null || !text.trim()}
        >
          {pending === "incident-update" ? (
            <Loader2 className="animate-spin" />
          ) : null}
          Post {visibility === "public" ? "public update" : "note"}
        </Button>
        <span className="text-xs tabular-nums text-muted-foreground">
          {text.length > 0 ? `${text.length}/4000` : "⌘↵"}
        </span>
      </div>
    </form>
  );
}

function Timeline({ updates }: { updates: Update[] }) {
  if (updates.length === 0) return <EmptyLine label="No updates" />;
  return (
    <ol className="flex flex-col">
      {updates.toReversed().map((update) => (
        <li
          key={update.id}
          className="grid grid-cols-[0.75rem_minmax(0,1fr)] gap-x-3 border-b border-border/60 py-3 last:border-b-0"
        >
          <span
            aria-hidden
            className={cn(
              "mt-1.5 size-2 rounded-full",
              update.visibility === "public"
                ? "bg-accent-strong"
                : "border border-muted-foreground/60",
            )}
          />
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
              <span className="font-medium text-accent-strong">
                {phaseLabels[update.state]}
              </span>
              <span
                className={cn(
                  "text-[11px] uppercase tracking-[0.08em]",
                  update.visibility === "public"
                    ? "text-accent-strong"
                    : "text-muted-foreground",
                )}
              >
                {update.visibility}
              </span>
              <MetaDot />
              <span className="text-muted-foreground">{update.author}</span>
              <MetaDot />
              <span className="text-muted-foreground">
                <Ago value={update.at} suffix />
              </span>
            </div>
            <Clamp
              text={update.text}
              className="text-[13px] leading-relaxed text-foreground"
            />
          </div>
        </li>
      ))}
    </ol>
  );
}

function Escalate({ incident }: { incident: IncidentDetail }) {
  const { run, pending } = useAdminAction();
  const titleId = useId();
  const bodyId = useId();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (body.trim())
          void run("incident-escalate", incident.id, { title, body });
      }}
    >
      <FieldRow label="Issue title" htmlFor={titleId}>
        <TextInput
          id={titleId}
          value={title}
          maxLength={200}
          placeholder={`Incident: ${incident.title}`}
          onChange={(event) => setTitle(event.target.value)}
        />
      </FieldRow>
      <FieldRow label="Diagnosis" htmlFor={bodyId}>
        <TextArea
          id={bodyId}
          rows={5}
          value={body}
          maxLength={60_000}
          className="font-mono text-xs"
          onChange={(event) => setBody(event.target.value)}
        />
      </FieldRow>
      <div className="sm:pl-[calc(8.5rem+1.5rem)]">
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={pending !== null || !body.trim()}
        >
          {pending === "incident-escalate" ? (
            <Loader2 className="animate-spin" />
          ) : null}
          Escalate
        </Button>
      </div>
    </form>
  );
}

export function IncidentRecord({
  incident,
  services,
  escalation,
}: {
  incident: IncidentDetail;
  services: ServiceRow[];
  escalation: boolean;
}) {
  const { run, commit, pending } = useAdminAction();
  const now = Date.now();
  const health = incidentStateHealth[incident.state];
  const resolved = incident.state === "resolved";

  return (
    <ConsolePage className="gap-10">
      <ConsoleTitle
        crumbs={[{ href: "/admin/incidents", label: "Incidents" }]}
        title={
          <TitleEdit
            value={incident.title}
            onCommit={(title) =>
              commit("incident-edit", incident.id, {
                title,
                serviceIds: incident.serviceIds,
              })
            }
          />
        }
        meta={
          <>
            <span
              className={cn(
                "inline-flex items-center gap-1.5 font-sans",
                resolved ? "text-muted-foreground" : healthText[health],
              )}
            >
              <Dot status={health} />
              {incidentStateLabels[incident.state]}
            </span>
            {!resolved ? (
              <>
                <MetaDot />
                <span className="font-sans">{phaseLabels[incident.phase]}</span>
              </>
            ) : null}
            <MetaDot />
            <span className="font-sans">
              {incidentSourceLabels[incident.source]}
            </span>
            <MetaDot />
            <span className="font-sans">
              started <Ago value={incident.startedAt} suffix />
            </span>
            <MetaDot />
            <span suppressHydrationWarning>
              {span(incidentDuration(incident, now))}
            </span>
            {incident.verdict ? (
              <>
                <MetaDot />
                <span className={verdictTone[incident.verdict]}>
                  {incident.verdict}
                </span>
              </>
            ) : null}
            {incident.issueUrl ? (
              <>
                <MetaDot />
                <a
                  href={incident.issueUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-0.5 text-foreground hover:text-accent-strong"
                >
                  issue
                  <ArrowUpRight className="size-3" />
                </a>
              </>
            ) : null}
          </>
        }
        actions={
          resolved ? null : (
            <>
              {incident.state === "open" ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending !== null}
                  onClick={() => void run("incident-acknowledge", incident.id)}
                >
                  {pending === "incident-acknowledge" ? (
                    <Loader2 className="animate-spin" />
                  ) : null}
                  Acknowledge
                </Button>
              ) : null}
              <Button
                size="sm"
                disabled={pending !== null}
                onClick={() => void run("incident-resolve", incident.id)}
              >
                {pending === "incident-resolve" ? (
                  <Loader2 className="animate-spin" />
                ) : null}
                Resolve
              </Button>
            </>
          )
        }
      />

      <div className="grid gap-10 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="order-2 flex min-w-0 flex-col gap-10 xl:order-1">
          <ConsoleSection label="Post update">
            <Composer incident={incident} />
          </ConsoleSection>

          <ConsoleSection label="Timeline" count={incident.updates.length}>
            <Timeline updates={incident.updates} />
          </ConsoleSection>

          <ConsoleSection label="Evidence" count={incident.evidence.length}>
            {incident.evidence.length === 0 ? (
              <EmptyLine label="—" />
            ) : (
              <LogBlock label="at open">
                {incident.evidence.map((item, index) => (
                  <div
                    key={`${item.source}-${item.at}-${index}`}
                    className="grid grid-cols-[minmax(0,9rem)_minmax(0,10rem)_5.5rem_minmax(0,1fr)] gap-x-3 py-0.5"
                  >
                    <span className="text-muted-foreground">
                      {item.at.slice(5, 16).replace("T", " ")}
                    </span>
                    <span className="truncate">{item.source}</span>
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

          {incident.issueUrl ? null : (
            <ConsoleSection label="Escalate">
              {escalation ? (
                <Escalate incident={incident} />
              ) : (
                <EmptyLine label="Not configured · STATUS_GITHUB_TOKEN" />
              )}
            </ConsoleSection>
          )}
        </div>
        <div className="order-1 min-w-0 xl:order-2">
          <ConsoleSection label="Details">
            <Facts
              className="sm:grid-cols-[7.5rem_minmax(0,1fr)]"
              items={[
                {
                  label: "Services",
                  value: (
                    <ServicesEditor incident={incident} services={services} />
                  ),
                },
                {
                  label: "Cause",
                  value: <CauseEdit incident={incident} />,
                },
                {
                  label: "Acknowledged",
                  value: <Ago value={incident.acknowledgedAt} suffix />,
                },
                {
                  label: "Recovered",
                  value: <Ago value={incident.recoveredAt} suffix />,
                },
                {
                  label: "Resolved",
                  value: <Ago value={incident.resolvedAt} suffix />,
                },
                {
                  label: "Verdict",
                  value: incident.verdict ? (
                    <span
                      className={cn(
                        "font-mono text-xs",
                        verdictTone[incident.verdict],
                      )}
                    >
                      {incident.verdict}
                    </span>
                  ) : (
                    "—"
                  ),
                },
                {
                  label: "Triage run",
                  value: incident.runId ? (
                    <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                      {incident.runId}
                      <CopyButton value={incident.runId} label="Copy run id" />
                    </span>
                  ) : (
                    "—"
                  ),
                },
                {
                  label: "Issue",
                  value: incident.issueUrl ? (
                    <a
                      href={incident.issueUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-0.5 break-all font-mono text-xs hover:underline"
                    >
                      {incident.issueUrl.replace(
                        /^https:\/\/github\.com\//,
                        "",
                      )}
                      <ArrowUpRight className="size-3 shrink-0" />
                    </a>
                  ) : (
                    "—"
                  ),
                },
                {
                  label: "Better Stack",
                  value: incident.betterStackId ? (
                    <span className="font-mono text-xs">
                      {incident.betterStackId}
                    </span>
                  ) : (
                    "—"
                  ),
                },
                {
                  label: "Id",
                  value: (
                    <span className="inline-flex items-center gap-1.5 break-all font-mono text-xs">
                      {incident.id}
                      <CopyButton
                        value={incident.id}
                        label="Copy incident id"
                      />
                    </span>
                  ),
                },
              ]}
            />
          </ConsoleSection>
        </div>
      </div>
    </ConsolePage>
  );
}

export function NewIncidentForm({ services }: { services: ServiceRow[] }) {
  const router = useRouter();
  const { run, pending } = useAdminAction();
  const titleId = useId();
  const servicesId = useId();
  const textId = useId();
  const [title, setTitle] = useState("");
  const [serviceIds, setServiceIds] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [touched, setTouched] = useState(false);
  const issues = {
    title: !title.trim()
      ? "Required"
      : title.length > 160
        ? "At most 160 characters"
        : null,
    services: serviceIds.length === 0 ? "Choose at least one" : null,
    text: !text.trim() ? "Required" : null,
  };
  const valid = !issues.title && !issues.services && !issues.text;

  return (
    <ConsolePage width="narrow" className="gap-8">
      <ConsoleTitle
        crumbs={[{ href: "/admin/incidents", label: "Incidents" }]}
        title="New incident"
      />
      <form
        className="flex flex-col gap-5"
        onSubmit={async (event) => {
          event.preventDefault();
          setTouched(true);
          if (!valid) return;
          const result = await run("incident-create", "", {
            title,
            serviceIds,
            text,
          });
          if (result.ok && result.id)
            router.push(`/admin/incidents/${encodeURIComponent(result.id)}`);
        }}
      >
        <FieldRow
          label="Title"
          htmlFor={titleId}
          issue={touched ? issues.title : null}
        >
          <TextInput
            id={titleId}
            autoFocus
            value={title}
            maxLength={160}
            invalid={touched && !!issues.title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </FieldRow>
        <FieldRow
          label="Services"
          htmlFor={servicesId}
          issue={touched ? issues.services : null}
        >
          <ServicePicker
            id={servicesId}
            services={services}
            value={serviceIds}
            onChange={setServiceIds}
            invalid={touched && !!issues.services}
          />
        </FieldRow>
        <FieldRow
          label="First update"
          htmlFor={textId}
          issue={touched ? issues.text : null}
          note="Public"
        >
          <TextArea
            id={textId}
            rows={5}
            value={text}
            maxLength={4000}
            invalid={touched && !!issues.text}
            onChange={(event) => setText(event.target.value)}
          />
        </FieldRow>
        <div className="flex items-center gap-2 border-t pt-5 sm:pl-[calc(8.5rem+1.5rem)]">
          <Button type="submit" disabled={pending !== null}>
            {pending ? <Loader2 className="animate-spin" /> : null}
            Publish
          </Button>
          <Button asChild variant="ghost">
            <Link href="/admin/incidents">Cancel</Link>
          </Button>
        </div>
      </form>
    </ConsolePage>
  );
}
