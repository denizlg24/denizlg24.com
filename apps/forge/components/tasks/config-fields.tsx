"use client";

import { formatBytes } from "@repo/cloud-ui/format";
import { Combobox, type ComboboxOption } from "@repo/console/combobox";
import { INPUT_CLASS, InlineEdit } from "@repo/console/inline-edit";
import { Facts } from "@repo/console/page";
import type { TaskType } from "@repo/schemas/cloud";
import { Switch } from "@repo/ui/switch";
import { cn } from "@repo/ui/utils";
import { ChevronDown, Plus, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { mergeContainers, ROLE_LABELS } from "@/lib/containers";
import {
  ALL,
  agentQuery,
  mongoDatabasesQuery,
  platformContainersQuery,
} from "@/lib/queries";
import { useQuery } from "@/lib/query";
import {
  type ConfigDraft,
  type ConfigField,
  type ConfigValue,
  checkTaskConfig,
  durationInput,
  fieldNumberInput,
  parseEnvLine,
  parseFieldNumber,
  type TaskConfigKey,
  taskConfigFields,
  withConfigValue,
} from "@/lib/tasks";

export type CommitField = (
  key: TaskConfigKey,
  value: ConfigValue | undefined,
) => Promise<void>;

/** The schema's message for a field once it holds `value`, or null. */
function issueFor(
  type: TaskType,
  draft: ConfigDraft,
  key: TaskConfigKey,
  value: ConfigValue | undefined,
): string | null {
  const check = checkTaskConfig(type, withConfigValue(draft, key, value));
  return check.ok ? null : (check.issues[key] ?? null);
}

function formatNumber(field: ConfigField, value: number): string {
  if (field.format === "bytes") return formatBytes(value);
  if (field.format === "ms") return durationInput(value);
  const text = value.toLocaleString("en-US");
  if (!field.suffix) return text;
  return field.suffix === "%" || field.suffix.startsWith("%")
    ? `${text}${field.suffix}`
    : `${text} ${field.suffix}`;
}

function NumberEditor({
  field,
  type,
  draft,
  fallback,
  onCommit,
}: {
  field: ConfigField;
  type: TaskType;
  draft: ConfigDraft;
  fallback: number | null;
  onCommit: CommitField;
}) {
  const value = draft[field.key];
  const current = typeof value === "number" ? value : null;
  const start = current ?? fallback ?? field.suggest ?? field.min ?? 0;
  return (
    <InlineEdit
      label={field.label}
      value={fieldNumberInput(field, start)}
      mono={field.format !== null}
      inputMode={field.format === null ? "decimal" : "text"}
      display={
        current === null ? (
          <span className="text-muted-foreground">
            {fallback === null
              ? "unset"
              : `${formatNumber(field, fallback)} · default`}
          </span>
        ) : (
          <span className="tabular-nums">{formatNumber(field, current)}</span>
        )
      }
      validate={(text) => {
        if (text.trim() === "") {
          return field.optional ? null : "Required";
        }
        const parsed = parseFieldNumber(field, text);
        if (parsed === null) {
          return field.format === "bytes"
            ? "A size like 500MB"
            : field.format === "ms"
              ? "A duration like 90s or 10m"
              : "A number";
        }
        return issueFor(type, draft, field.key, parsed);
      }}
      onCommit={(text) => {
        if (text.trim() === "") return onCommit(field.key, undefined);
        const parsed = parseFieldNumber(field, text);
        return parsed === null
          ? Promise.reject(new Error("Invalid value"))
          : onCommit(field.key, parsed);
      }}
    />
  );
}

function TextEditor({
  field,
  type,
  draft,
  fallback,
  onCommit,
}: {
  field: ConfigField;
  type: TaskType;
  draft: ConfigDraft;
  fallback: string | null;
  onCommit: CommitField;
}) {
  const value = draft[field.key];
  const current = typeof value === "string" ? value : null;
  return (
    <InlineEdit
      label={field.label}
      value={current ?? fallback ?? (field.path ? "/" : "")}
      mono
      display={
        current === null ? (
          <span className="text-muted-foreground">
            {fallback ? `${fallback} · default` : "unset"}
          </span>
        ) : (
          current
        )
      }
      validate={(text) =>
        text.trim() === ""
          ? field.optional
            ? null
            : "Required"
          : issueFor(type, draft, field.key, text.trim())
      }
      onCommit={(text) =>
        onCommit(field.key, text.trim() === "" ? undefined : text.trim())
      }
    />
  );
}

function BooleanEditor({
  field,
  draft,
  onCommit,
}: {
  field: ConfigField;
  draft: ConfigDraft;
  onCommit: CommitField;
}) {
  const value = draft[field.key];
  const checked =
    typeof value === "boolean" ? value : field.defaultValue === true;
  const [pending, setPending] = useState(false);
  return (
    <span className="flex min-h-7 items-center gap-2.5">
      <Switch
        aria-label={field.label}
        checked={checked}
        disabled={pending}
        onCheckedChange={(next) => {
          setPending(true);
          void onCommit(field.key, next)
            .catch(() => {})
            .finally(() => setPending(false));
        }}
      />
      <span className="text-xs text-muted-foreground">
        {checked ? "on" : "off"}
      </span>
    </span>
  );
}

function Chip({
  children,
  onRemove,
  label,
}: {
  children: ReactNode;
  onRemove?: () => void;
  label: string;
}) {
  return (
    <span className="inline-flex h-6 max-w-full items-center gap-1 rounded-md bg-surface/70 pr-1 pl-2 font-mono text-[11px] text-accent-strong dark:bg-surface">
      <span className="truncate">{children}</span>
      {onRemove ? (
        <button
          type="button"
          aria-label={`Remove ${label}`}
          onClick={onRemove}
          className="rounded p-0.5 text-muted-foreground hover:text-status-critical"
        >
          <X className="size-3" />
        </button>
      ) : null}
    </span>
  );
}

/** A free-text list: chips plus an add field that opens prefilled. */
function ListEditor({
  label,
  items,
  prefill,
  validateItem,
  onChange,
  render = (item) => item,
  verbatim = false,
}: {
  label: string;
  items: readonly string[];
  prefill: string;
  validateItem: (item: string) => string | null;
  onChange: (items: string[]) => Promise<void>;
  render?: (item: string) => ReactNode;
  /** Keep whitespace in an entry: arguments and environment values are exact. */
  verbatim?: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState(prefill);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const entry = (raw: string) => (verbatim ? raw : raw.trim());
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (adding) inputRef.current?.focus();
  }, [adding]);
  const issue = adding && entry(text) ? validateItem(entry(text)) : null;
  const message = issue ?? failure;

  const commit = async (next: string[]) => {
    if (pending) return false;
    setFailure(null);
    setPending(true);
    try {
      await onChange(next);
      return true;
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Request failed");
      return false;
    } finally {
      setPending(false);
    }
  };

  const add = async () => {
    const value = entry(text);
    if (!value) {
      setAdding(false);
      return;
    }
    if (issue) return;
    if (await commit([...items, value])) {
      setText(prefill);
      setAdding(false);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-1.5 py-0.5">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {items.map((item, index) => (
          <Chip
            key={`${item}-${index}`}
            label={item}
            onRemove={
              pending
                ? undefined
                : () =>
                    void commit(
                      items.filter((_, position) => position !== index),
                    )
            }
          >
            {render(item)}
          </Chip>
        ))}
        {adding ? (
          <input
            ref={inputRef}
            aria-label={`Add to ${label}`}
            value={text}
            disabled={pending}
            aria-invalid={message !== null}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void add();
              } else if (event.key === "Escape") {
                event.preventDefault();
                setAdding(false);
                setText(prefill);
              }
            }}
            onBlur={() => {
              if (!entry(text) || text === prefill) {
                setAdding(false);
                setText(prefill);
              }
            }}
            className={cn(INPUT_CLASS, "h-6 max-w-64 font-mono text-[11px]")}
          />
        ) : (
          <button
            type="button"
            disabled={pending}
            onClick={() => setAdding(true)}
            className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong"
          >
            <Plus className="size-3" />
            Add
          </button>
        )}
      </div>
      {message ? (
        <p role="alert" className="text-xs text-status-critical">
          {message}
        </p>
      ) : null}
    </div>
  );
}

/** A multi-select over things that exist, with chips for the chosen ones. */
function PickerEditor({
  label,
  options,
  selected,
  multiple,
  emptyLabel,
  onChange,
}: {
  label: string;
  options: readonly ComboboxOption[];
  selected: readonly string[];
  multiple: boolean;
  emptyLabel: string;
  onChange: (value: string[]) => Promise<void>;
}) {
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const known = new Set(options.map((option) => option.value));
  const all: ComboboxOption[] = [
    ...options,
    ...selected
      .filter((value) => !known.has(value))
      .map((value) => ({ value, label: value, hint: "not found" })),
  ];
  const change = (value: string[]) => {
    if (pending) return;
    setFailure(null);
    setPending(true);
    void onChange(value)
      .catch((error: unknown) =>
        setFailure(error instanceof Error ? error.message : "Request failed"),
      )
      .finally(() => setPending(false));
  };
  return (
    <div className="flex min-w-0 flex-col gap-1.5 py-0.5">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {selected.map((value) => (
          <Chip
            key={value}
            label={value}
            onRemove={
              multiple && !pending
                ? () => change(selected.filter((entry) => entry !== value))
                : undefined
            }
          >
            {value}
          </Chip>
        ))}
        <Combobox
          options={all}
          value={selected}
          multiple={multiple}
          onChange={change}
          placeholder={`Search ${label.toLowerCase()}`}
          trigger={
            <button
              type="button"
              disabled={pending}
              aria-label={`Choose ${label.toLowerCase()}`}
              className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong"
            >
              {selected.length === 0 ? emptyLabel : multiple ? "Add" : "Change"}
              <ChevronDown className="size-3 opacity-60" />
            </button>
          }
        />
      </div>
      {failure ? (
        <p role="alert" className="text-xs text-status-critical">
          {failure}
        </p>
      ) : null}
    </div>
  );
}

function stringList(value: ConfigValue | undefined): string[] {
  return Array.isArray(value) ? value : [];
}

function useContainerOptions(enabled: boolean): ComboboxOption[] {
  const agent = useQuery(agentQuery, enabled ? ALL : null);
  const platform = useQuery(platformContainersQuery, enabled ? ALL : null);
  return mergeContainers(
    agent.data?.agent?.containers ?? null,
    platform.data ?? null,
  )
    .map((container) => ({
      value: container.name,
      label: container.name,
      group: ROLE_LABELS[container.role],
      keywords: [container.image, container.shortId, container.project ?? ""],
      hint: container.project ?? container.state,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

function useMongoOptions(enabled: boolean): ComboboxOption[] {
  const databases = useQuery(mongoDatabasesQuery, enabled ? ALL : null);
  return (databases.data ?? []).map((database) => ({
    value: database.name,
    label: database.name,
    hint: formatBytes(database.sizeBytes),
  }));
}

/**
 * A task type's config as label/value rows, each value editable in place and
 * checked against the API's schema as it is typed. `fallbacks` are what the
 * server uses for an optional field left unset; they show as the default and
 * prefill the editor.
 */
export function ConfigFields({
  type,
  draft,
  onCommit,
  fallbacks = {},
  leading = [],
}: {
  type: TaskType;
  draft: ConfigDraft;
  onCommit: CommitField;
  fallbacks?: ConfigDraft;
  /** Rows before the config's own (a name). */
  leading?: readonly { label: string; value: ReactNode }[];
}) {
  const fields = taskConfigFields(type);
  const keys = new Set(fields.map((field) => field.key));
  const containers = useContainerOptions(keys.has("containerNames"));
  const mongo = useMongoOptions(keys.has("databases"));

  const listCommit =
    (field: ConfigField) =>
    (items: string[]): Promise<void> => {
      const value = items.length === 0 && field.optional ? undefined : items;
      const issue = issueFor(type, draft, field.key, value);
      return issue
        ? Promise.reject(new Error(issue))
        : onCommit(field.key, value);
    };

  const editor = (field: ConfigField): ReactNode => {
    const fallback = fallbacks[field.key];
    switch (field.kind) {
      case "number":
        return (
          <NumberEditor
            field={field}
            type={type}
            draft={draft}
            fallback={typeof fallback === "number" ? fallback : null}
            onCommit={onCommit}
          />
        );
      case "boolean":
        return (
          <BooleanEditor field={field} draft={draft} onCommit={onCommit} />
        );
      case "string":
        return (
          <TextEditor
            field={field}
            type={type}
            draft={draft}
            fallback={typeof fallback === "string" ? fallback : null}
            onCommit={onCommit}
          />
        );
      case "list": {
        const items = stringList(draft[field.key]);
        if (field.key === "containerNames") {
          return (
            <PickerEditor
              label={field.label}
              options={containers}
              selected={items}
              multiple
              emptyLabel="Choose"
              onChange={listCommit(field)}
            />
          );
        }
        if (field.key === "databases") {
          return (
            <PickerEditor
              label={field.label}
              options={mongo}
              selected={items}
              multiple={false}
              emptyLabel="All databases"
              onChange={listCommit(field)}
            />
          );
        }
        const fallbackItems = stringList(fallback);
        return (
          <ListEditor
            label={field.label}
            items={items.length > 0 ? items : fallbackItems}
            prefill={field.path ? "/data/" : ""}
            validateItem={(item) =>
              issueFor(type, draft, field.key, [...items, item])
            }
            verbatim={field.key === "args"}
            onChange={listCommit(field)}
          />
        );
      }
      case "record": {
        const value = draft[field.key];
        const record =
          value !== undefined &&
          typeof value === "object" &&
          !Array.isArray(value)
            ? value
            : {};
        const lines = Object.entries(record).map(
          ([key, entry]) => `${key}=${entry}`,
        );
        return (
          <ListEditor
            label={field.label}
            items={lines}
            prefill="KEY="
            verbatim
            validateItem={(line) =>
              parseEnvLine(line) === null ? "KEY=value" : null
            }
            onChange={(next) => {
              const entries = next
                .map(parseEnvLine)
                .filter((entry): entry is [string, string] => entry !== null);
              const result =
                entries.length === 0 && field.optional
                  ? undefined
                  : Object.fromEntries(entries);
              const issue = issueFor(type, draft, field.key, result);
              return issue
                ? Promise.reject(new Error(issue))
                : onCommit(field.key, result);
            }}
          />
        );
      }
    }
  };

  const rows = [
    ...leading,
    ...fields.map((field) => ({ label: field.label, value: editor(field) })),
  ];
  if (rows.length === 0) {
    return <p className="text-[13px] text-muted-foreground">No settings</p>;
  }
  return <Facts items={rows} />;
}
