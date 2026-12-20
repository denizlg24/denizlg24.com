"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { deployApi } from "@repo/cloud-ui/deploy/api";
import { DEFAULT_CPU_LIMIT, MIN_MEMORY_MB } from "@repo/schemas/cloud";
import type {
  ParsedResourceId,
  Resource,
  SiteResource,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { Properties, Property } from "@repo/ui/properties";
import { Section, SectionLabel } from "@repo/ui/section";
import { cn } from "@repo/ui/utils";
import { Braces, Loader2, Pause, Play, Trash2 } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useState } from "react";
import { CopyInline } from "@/components/console/code-block";
import type { ComboboxOption } from "@/components/console/combobox";
import { ResourceSliders } from "@/components/console/resource-sliders";
import { TypedConfirm } from "@/components/console/typed-confirm";
import { useNow } from "@/components/console/use-now";
import { useUrlState } from "@/components/console/use-url-state";
import {
  FRAMEWORK_IDS,
  FrameworkMark,
  frameworkLabel,
} from "@/components/marks";
import { DeleteDialog } from "@/components/resource/delete-resource";
import {
  refreshAfterWrite,
  useResourceEdit,
} from "@/components/resource/edit-context";
import {
  PropertyField,
  PropertyValue,
  StagedPick,
} from "@/components/resource/property-field";
import { SiteSettingsTab } from "@/components/resource/settings-editor";
import { TagsEditor } from "@/components/resource/tags-editor";
import { DomainsTab } from "@/components/resource/type-tabs";
import { JobSection, JobSettings } from "@/components/scheduler/job-settings";
import { isDeletable, retentionDays } from "@/lib/console/delete-model";
import { editableFields, fieldKey, valueAtPath } from "@/lib/console/fields";
import { shortAge } from "@/lib/console/format";
import { TYPE_LABEL } from "@/lib/console/kinds";
import {
  RESOURCE_KEYS,
  type ResourceKey,
  type ResourceValues,
} from "@/lib/console/resource-scale";
import { groupHref, resourceTabHref } from "@/lib/console/routes";
import {
  fieldLabel,
  type SettingsSection,
  type SettingsSectionId,
  settingsSections,
} from "@/lib/console/settings-sections";
import { deployCapacityQuery } from "@/lib/overview-queries";
import { ALL } from "@/lib/platform-queries";

const FRAMEWORK_OPTIONS: ComboboxOption[] = FRAMEWORK_IDS.map((id) => ({
  value: id,
  label: frameworkLabel(id),
  keywords: [id],
  icon: (
    <FrameworkMark framework={id} size="sm" className="text-accent-strong" />
  ),
}));

const ROW =
  "grid min-h-11 grid-cols-1 items-start gap-x-8 gap-y-1 border-b border-border/60 py-2 last:border-b-0 sm:grid-cols-[minmax(10rem,15rem)_minmax(0,1fr)]";

function Row({
  label,
  hint,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={ROW}>
      <div className="flex min-h-7 min-w-0 flex-col justify-center">
        <span className="text-[13px] text-foreground">{label}</span>
        {hint ? (
          <span className="truncate font-mono text-[11px] text-muted-foreground/80">
            {hint}
          </span>
        ) : null}
      </div>
      <div className="flex min-h-7 min-w-0 flex-col justify-center">
        {children}
      </div>
    </div>
  );
}

// The GC pass hands primary to an active manual domain, so a generated row
// asking for it back would be undone; the API refuses it for the same reason.
function lockedField(resource: Resource, key: string): boolean {
  return (
    resource.type === "Deniz.Web/sites/domains" &&
    resource.properties.origin === "generated" &&
    !resource.properties.isPrimary &&
    key === "isPrimary"
  );
}

function Fields({ keys }: { keys: readonly string[] }) {
  const { resource } = useResourceEdit();
  const specs = new Map(
    editableFields(resource.type).map((field) => [fieldKey(field.path), field]),
  );
  if (keys.length === 0) return null;
  return (
    <div className="flex flex-col">
      {keys.map((key) => {
        const field = lockedField(resource, key) ? undefined : specs.get(key);
        if (!field) return null;
        return (
          <Row key={key} label={fieldLabel(key)} hint={key}>
            <PropertyField
              field={field}
              options={key === "framework" ? FRAMEWORK_OPTIONS : undefined}
            />
          </Row>
        );
      })}
    </div>
  );
}

function savedResources(
  properties: Readonly<Record<string, unknown>>,
): ResourceValues {
  const read = (key: ResourceKey) => {
    const value = valueAtPath(properties, [key]);
    return typeof value === "number" ? value : null;
  };
  return {
    memoryReservationMb: read("memoryReservationMb") ?? MIN_MEMORY_MB,
    memoryLimitMb: read("memoryLimitMb"),
    cpuLimit: read("cpuLimit") ?? DEFAULT_CPU_LIMIT,
  };
}

function ResourceRow({
  field,
  label,
  children,
}: {
  field: ResourceKey;
  label: string;
  children: ReactNode;
}) {
  return (
    <Row label={label} hint={field}>
      {children}
    </Row>
  );
}

/**
 * The three resource fields as one draft: sliders stage it, the what-if and
 * Apply below write only the keys that moved, each checked with its schema.
 */
function Resources() {
  const { resource, writer } = useResourceEdit();
  const [edits, setEdits] = useState<Partial<ResourceValues>>({});
  const [applying, setApplying] = useState(false);
  const specs = new Map(
    editableFields(resource.type).map((field) => [fieldKey(field.path), field]),
  );
  const saved = savedResources(resource.properties);
  const shown: ResourceValues = { ...saved, ...edits };
  const properties: Record<string, unknown> = {};
  const issues: Partial<Record<ResourceKey, string>> = {};
  for (const key of RESOURCE_KEYS) {
    if (shown[key] === saved[key]) continue;
    properties[key] = shown[key];
    const result = specs.get(key)?.schema.safeParse(shown[key]);
    if (result && !result.success) {
      issues[key] = result.error.issues[0]?.message ?? "Invalid";
    }
  }
  const change =
    Object.keys(properties).length > 0 && Object.keys(issues).length === 0
      ? { properties }
      : null;
  return (
    <div className="flex flex-col">
      <ResourceSliders
        value={shown}
        onChange={(next) =>
          setEdits((current) => {
            const touched = { ...current };
            if (next.memoryReservationMb !== shown.memoryReservationMb) {
              touched.memoryReservationMb = next.memoryReservationMb;
            }
            if (next.memoryLimitMb !== shown.memoryLimitMb) {
              touched.memoryLimitMb = next.memoryLimitMb;
            }
            if (next.cpuLimit !== shown.cpuLimit) {
              touched.cpuLimit = next.cpuLimit;
            }
            return touched;
          })
        }
        row={ResourceRow}
        savedReservationMb={saved.memoryReservationMb}
        disabled={!writer || applying}
        issues={issues}
      />
      {change ? (
        <StagedPick
          change={change}
          onPendingChange={setApplying}
          onDone={() => {
            setEdits({});
            setApplying(false);
            deployCapacityQuery.invalidate(ALL);
          }}
        />
      ) : null}
    </div>
  );
}

function General({ section }: { section: SettingsSection }) {
  const { resource } = useResourceEdit();
  const now = useNow();
  return (
    <div className="flex flex-col gap-10">
      <div className="flex flex-col">
        <Row label="Name">
          <span className="font-mono text-xs text-accent-strong">
            {resource.name}
          </span>
        </Row>
        <Row label="Type">
          <span className="text-[13px] text-accent-strong">
            {TYPE_LABEL[resource.type]}
          </span>
        </Row>
        <Row label="Group">
          <Link
            href={groupHref(resource.group)}
            className="w-fit font-mono text-xs text-accent-strong hover:underline"
          >
            {resource.group}
          </Link>
        </Row>
        <Row label="Resource id">
          <CopyInline
            value={resource.id}
            label="Copy id"
            className="font-mono text-xs text-foreground"
          />
        </Row>
        {resource.physicalName ? (
          <Row label="Physical name">
            <CopyInline
              value={resource.physicalName}
              label="Copy physical name"
              className="font-mono text-xs text-foreground"
            />
          </Row>
        ) : null}
        <Row label="Created">
          <span className="text-[13px] text-foreground">
            {shortAge(resource.systemData.createdAt, now)}
            <span className="ml-1.5 text-xs text-muted-foreground">
              by {resource.systemData.createdBy}
            </span>
          </span>
        </Row>
      </div>
      {section.fields.length > 0 ? <Fields keys={section.fields} /> : null}
      <TagsEditor />
    </div>
  );
}

/** One level of nesting flattened to `repository.owner`; deeper stays JSON. */
function propertyRows(
  properties: Record<string, unknown>,
): { path: string[]; value: unknown }[] {
  return Object.entries(properties).flatMap(([key, value]) =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? Object.entries(value).map(([inner, innerValue]) => ({
          path: [key, inner],
          value: innerValue,
        }))
      : [{ path: [key], value }],
  );
}

/** The raw property grid, every key as the API names it, editable where it can be. */
function Advanced() {
  const { resource } = useResourceEdit();
  const fields = new Map(
    editableFields(resource.type).map((field) => [fieldKey(field.path), field]),
  );
  const rows = propertyRows(resource.properties);
  const half = Math.ceil(rows.length / 2);
  const json = resourceTabHref(resource.id, "json");
  return (
    <Section
      title="Properties"
      count={rows.length}
      actions={
        json ? (
          <Button
            variant="ghost"
            size="sm"
            asChild
            className="text-muted-foreground"
          >
            <Link href={json}>
              <Braces />
              JSON
            </Link>
          </Button>
        ) : null
      }
    >
      {rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">—</p>
      ) : (
        <div className="grid gap-x-12 xl:grid-cols-2">
          {[rows.slice(0, half), rows.slice(half)].map((column, index) => (
            <Properties key={index}>
              {column.map((row) => {
                const key = fieldKey(row.path);
                const field = lockedField(resource, key)
                  ? undefined
                  : fields.get(key);
                return (
                  <Property
                    key={key}
                    label={<span className="font-mono text-xs">{key}</span>}
                    className="grid-cols-[minmax(8rem,13rem)_minmax(0,1fr)] items-start [&>dd]:flex [&>dd]:min-h-8 [&>dd]:flex-col [&>dd]:justify-center [&>dt]:min-h-8"
                  >
                    {field ? (
                      <PropertyField field={field} />
                    ) : (
                      <PropertyValue value={row.value} />
                    )}
                  </Property>
                );
              })}
            </Properties>
          ))}
        </div>
      )}
    </Section>
  );
}

function DangerRow({
  title,
  detail,
  action,
}: {
  title: string;
  detail: ReactNode;
  action: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-border/60 py-3 last:border-b-0">
      <div className="flex min-w-0 flex-col">
        <span className="text-[13px] font-medium text-accent-strong">
          {title}
        </span>
        <span className="text-xs text-muted-foreground">{detail}</span>
      </div>
      {action}
    </div>
  );
}

function PauseRow({ site }: { site: SiteResource }) {
  const now = useNow();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const paused = site.properties.pausedAt;

  const run = async (action: "pause" | "resume") => {
    setPending(true);
    setFailure(null);
    try {
      const target = await deployApi.targetBySlug(site.properties.projectSlug);
      if (action === "pause") await deployApi.pauseTarget(target.id);
      else await deployApi.resumeTarget(target.id);
      setConfirming(false);
      refreshAfterWrite(site.id);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <DangerRow
        title={paused ? "Resume" : "Pause"}
        detail={
          failure && !confirming ? (
            <span role="alert" className="text-status-critical">
              {failure}
            </span>
          ) : paused ? (
            `Paused ${shortAge(paused, now)} ago`
          ) : (
            "Running"
          )
        }
        action={
          paused ? (
            <Button
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() => void run("resume")}
            >
              {pending ? <Loader2 className="animate-spin" /> : <Play />}
              Resume
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() => setConfirming(true)}
            >
              <Pause />
              Pause
            </Button>
          )
        }
      />
      {confirming ? (
        <TypedConfirm
          open
          onOpenChange={(next) => {
            if (!next) {
              setConfirming(false);
              setFailure(null);
            }
          }}
          title={`Pause ${site.name}`}
          keyword={site.name}
          actionLabel="Pause"
          pending={pending}
          error={failure}
          onConfirm={() => void run("pause")}
        >
          <p className="text-muted-foreground">
            Production stops; resuming rebuilds the last production commit.
          </p>
        </TypedConfirm>
      ) : null}
    </>
  );
}

function Danger() {
  const { resource, writer } = useResourceEdit();
  const [deleting, setDeleting] = useState(false);
  const retention = retentionDays(resource.type, null);
  return (
    <Section title="Danger zone">
      <div className="flex flex-col border-l-2 border-destructive/60 pl-4">
        {resource.type === "Deniz.Web/sites" ? (
          <PauseRow site={resource} />
        ) : null}
        {writer && isDeletable(resource.type) ? (
          <DangerRow
            title={`Delete ${TYPE_LABEL[resource.type]}`}
            detail={
              resource.type === "Deniz.KeyVault/vaults/secrets"
                ? "Recoverable for the vault's retention"
                : retention === null
                  ? "Deleted outright"
                  : `Recoverable for ${retention} days`
            }
            action={
              <Button
                variant="outline"
                size="sm"
                className="border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => setDeleting(true)}
              >
                <Trash2 />
                Delete
              </Button>
            }
          />
        ) : null}
      </div>
      <DeleteDialog open={deleting} onOpenChange={setDeleting} />
    </Section>
  );
}

function SectionBody({
  section,
  siteId,
}: {
  section: SettingsSection;
  siteId: ParsedResourceId;
}) {
  switch (section.id) {
    case "general":
      return <General section={section} />;
    case "environment":
      return <SiteSettingsTab siteId={siteId} />;
    case "domains":
      return <DomainsBody />;
    case "advanced":
      return <Advanced />;
    case "resources":
      return <Resources />;
    case "danger":
      return <Danger />;
    case "schedule":
    case "target":
    case "execution":
    case "notifications":
      return <JobSection id={section.id} />;
    default:
      return <Fields keys={section.fields} />;
  }
}

function DomainsBody() {
  const { resource } = useResourceEdit();
  return <DomainsTab resource={resource} />;
}

function isSection(
  sections: readonly SettingsSection[],
  value: string,
): value is SettingsSectionId {
  return sections.some((section) => section.id === value);
}

/**
 * Every resource's Settings: a section index on the left (a scrolling row on
 * narrow screens), one section at a time on the right, chosen by `?section=`.
 * Switching sections drops the other query keys, so each section's own
 * filters start clean.
 */
export function SettingsTab({ id }: { id: ParsedResourceId }) {
  const { resource } = useResourceEdit();
  const pathname = usePathname();
  const url = useUrlState();
  const sections = settingsSections(resource.type);
  const requested = url.get("section");
  const active: SettingsSectionId = isSection(sections, requested)
    ? requested
    : "general";
  const current =
    sections.find((section) => section.id === active) ?? sections[0];
  if (!current) return null;

  const body = (
    <div className="grid gap-x-12 gap-y-6 lg:grid-cols-[11rem_minmax(0,1fr)]">
      <nav
        aria-label="Settings sections"
        className="-mx-4 flex gap-1 overflow-x-auto px-4 [scrollbar-width:none] lg:sticky lg:top-6 lg:mx-0 lg:flex-col lg:self-start lg:overflow-visible lg:px-0"
      >
        {sections.map((section) => {
          const selected = section.id === current.id;
          return (
            <Link
              key={section.id}
              href={
                section.id === "general"
                  ? pathname
                  : `${pathname}?section=${section.id}`
              }
              scroll={false}
              aria-current={selected ? "page" : undefined}
              className={cn(
                "relative flex h-8 shrink-0 items-center rounded-md px-2.5 text-[13px] transition-colors lg:rounded-none lg:border-l-2 lg:pl-3",
                selected
                  ? "bg-surface font-medium text-accent-strong lg:border-accent-strong lg:bg-transparent"
                  : "text-muted-foreground hover:text-accent-strong lg:border-transparent lg:hover:border-border",
                section.id === "danger" &&
                  !selected &&
                  "text-destructive/80 hover:text-destructive",
              )}
            >
              {section.label}
            </Link>
          );
        })}
      </nav>
      <div
        key={current.id}
        className="flex min-w-0 flex-col gap-4 animate-in fade-in-0 duration-200 motion-reduce:animate-none"
      >
        {current.id === "danger" || current.id === "advanced" ? null : (
          <SectionLabel>{current.label}</SectionLabel>
        )}
        <SectionBody section={current} siteId={id} />
      </div>
    </div>
  );
  return resource.type === "Deniz.Scheduler/jobs" ? (
    <JobSettings job={resource}>{body}</JobSettings>
  ) : (
    body
  );
}
