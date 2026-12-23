"use client";

import { FilterBar } from "@repo/console/filter-bar";
import { EmptyLine } from "@repo/console/page";
import { LABEL_CLASS } from "@repo/console/sort-header";
import type { ChatMessage } from "@repo/llm-core/contract";
import { Button } from "@repo/ui/button";
import { Checkbox } from "@repo/ui/checkbox";
import { cn } from "@repo/ui/utils";
import { Download, Plus, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";
import { addItems, deleteItems, updateItem } from "@/app/actions/datasets";
import type { ItemInput } from "@/lib/dataset-lines";
import type { DatasetItem } from "@/lib/datasets";
import { issueText, lastUserText } from "@/lib/messages";
import { TextArea, TextInput } from "./form";
import { MessagesEditor } from "./messages-editor";
import { Pager } from "./pager";
import { head, row } from "./table";
import { Ago } from "./time";
import { useRun } from "./use-run";
import { useServerUrl } from "./use-server-url";

const COLUMNS =
  "grid-cols-[1rem_minmax(0,1fr)_minmax(0,6rem)] md:grid-cols-[1rem_minmax(0,3fr)_minmax(0,2fr)_minmax(0,2fr)_3rem]";

function VariableRows({
  value,
  onChange,
}: {
  value: [string, string][];
  onChange: (value: [string, string][]) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      {value.map(([name, text], index) => (
        <div
          key={index}
          className="grid grid-cols-[8rem_minmax(0,1fr)_auto] items-start gap-1.5"
        >
          <TextInput
            mono
            aria-label={`Name of variable ${index + 1}`}
            value={name}
            onChange={(event) =>
              onChange(
                value.map((entry, at) =>
                  at === index ? [event.target.value, entry[1]] : entry,
                ),
              )
            }
          />
          <TextArea
            rows={1}
            aria-label={`Value of variable ${index + 1}`}
            className="max-h-40 min-h-8"
            value={text}
            onChange={(event) =>
              onChange(
                value.map((entry, at) =>
                  at === index ? [entry[0], event.target.value] : entry,
                ),
              )
            }
          />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove variable ${index + 1}`}
            onClick={() => onChange(value.filter((_, at) => at !== index))}
          >
            <X />
          </Button>
        </div>
      ))}
      <Button
        variant="ghost"
        size="sm"
        className="-ml-2 self-start"
        onClick={() => onChange([...value, ["", ""]])}
      >
        <Plus />
        Variable
      </Button>
    </div>
  );
}

function ItemEditor({
  item,
  action,
  onSave,
  onClose,
}: {
  item: Pick<DatasetItem, "messages" | "variables" | "expected"> & {
    sourceTraceId?: string | null;
  };
  action: string;
  onSave: (input: ItemInput) => Promise<boolean>;
  onClose: () => void;
}) {
  const id = useId();
  const [messages, setMessages] = useState<ChatMessage[]>(item.messages);
  const [variables, setVariables] = useState<[string, string][]>(
    Object.entries(item.variables),
  );
  const [expected, setExpected] = useState(item.expected ?? "");
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    const saved = await onSave({
      messages,
      variables: Object.fromEntries(
        variables.filter(([name]) => name.trim() !== ""),
      ),
      expected: expected === "" ? null : expected,
    });
    setSaving(false);
    if (saved) onClose();
  };
  return (
    <form
      className="flex flex-col gap-4 border-b border-border/60 py-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          if (issueText(messages) === null) void save();
        } else if (event.key === "Escape") onClose();
      }}
    >
      <div className="grid gap-x-10 gap-y-5 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <MessagesEditor value={messages} onChange={setMessages} minRows={2} />
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor={`${id}-expected`}
              className="text-xs text-muted-foreground"
            >
              Expected
            </label>
            <TextArea
              id={`${id}-expected`}
              className="max-h-72"
              value={expected}
              onChange={(event) => setExpected(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-xs text-muted-foreground">Variables</span>
            <VariableRows value={variables} onChange={setVariables} />
          </div>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={saving || issueText(messages) !== null}
        >
          {action}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <span className="flex-1" />
        {item.sourceTraceId ? (
          <Link
            href={`/traces/${item.sourceTraceId}`}
            className="font-mono text-xs text-muted-foreground hover:text-accent-strong"
          >
            {item.sourceTraceId}
          </Link>
        ) : null}
      </div>
    </form>
  );
}

export function DatasetItems({
  datasetId,
  items,
  total,
  pageSize,
}: {
  datasetId: string;
  items: DatasetItem[];
  total: number;
  pageSize: number;
}) {
  const url = useServerUrl(["page"]);
  const { run, pending } = useRun();
  const [open, setOpen] = useState<string | null>(null);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const page = Math.max(0, Number(url.get("page")) || 0);
  const every =
    items.length > 0 && items.every((item) => selected.includes(item.id));
  return (
    <div className="flex flex-col gap-4">
      <FilterBar
        primary
        query={url.get("q")}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Search text"
        shown={total}
        facets={[
          {
            key: "expected",
            label: "Expected",
            options: [
              { value: "yes", label: "With" },
              { value: "no", label: "Without" },
            ],
            selected: url.getAll("expected"),
            onChange: (value) => url.set({ expected: value.slice(-1) }),
          },
        ]}
      >
        {selected.length > 0 ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={pending !== null}
            onClick={async () => {
              const result = await run(
                "delete",
                () => deleteItems(datasetId, [...selected]),
                `${selected.length} deleted`,
              );
              if (result !== undefined) setSelected([]);
            }}
          >
            <Trash2 />
            Delete {selected.length}
          </Button>
        ) : null}
        <Button asChild variant="ghost" size="icon-sm">
          <a
            href={`/api/datasets/${datasetId}/export`}
            download
            aria-label="Export JSONL"
            title="Export JSONL"
          >
            <Download />
          </a>
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Add an item"
          title="Add an item"
          onClick={() => setOpen(open === "new" ? null : "new")}
        >
          <Plus />
        </Button>
      </FilterBar>
      {open === "new" ? (
        <ItemEditor
          action="Add"
          item={{
            messages: [{ role: "user", content: "" }],
            variables: Object.fromEntries(
              Object.keys(items[0]?.variables ?? {}).map((name) => [name, ""]),
            ),
            expected: null,
          }}
          onClose={() => setOpen(null)}
          onSave={async (input) =>
            (await run("add", () => addItems(datasetId, [input]))) !== undefined
          }
        />
      ) : null}
      {items.length === 0 ? (
        <EmptyLine label={url.get("q") ? "No matches" : "No items"} />
      ) : (
        <div className={cn("transition-opacity", url.pending && "opacity-60")}>
          <div className={head(COLUMNS)}>
            <Checkbox
              aria-label="Select the page"
              checked={every}
              onCheckedChange={(checked) =>
                setSelected(
                  checked === true ? items.map((item) => item.id) : [],
                )
              }
            />
            <span className={LABEL_CLASS}>Input</span>
            <span className={LABEL_CLASS}>Expected</span>
            <span className={cn(LABEL_CLASS, "hidden md:block")}>
              Variables
            </span>
            <span className={cn(LABEL_CLASS, "hidden text-right md:block")}>
              Age
            </span>
          </div>
          <ul>
            {items.map((item) => {
              const expanded = open === item.id;
              const names = Object.keys(item.variables);
              return (
                <li key={item.id}>
                  <div
                    className={cn(
                      row(COLUMNS, "min-h-9 text-xs text-muted-foreground"),
                      "relative transition-colors hover:bg-surface/60",
                    )}
                  >
                    <Checkbox
                      aria-label={`Select ${lastUserText(item.messages).slice(0, 40)}`}
                      checked={selected.includes(item.id)}
                      className="relative z-10"
                      onCheckedChange={(checked) =>
                        setSelected((current) =>
                          checked === true
                            ? [...current, item.id]
                            : current.filter((id) => id !== item.id),
                        )
                      }
                    />
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => setOpen(expanded ? null : item.id)}
                      className="min-w-0 truncate text-left text-[13px] text-accent-strong after:absolute after:inset-0 focus-visible:underline focus-visible:outline-none"
                    >
                      {item.messages.length > 1 ? (
                        <span className="mr-2 text-xs text-muted-foreground">
                          {item.messages.length} turns
                        </span>
                      ) : null}
                      {lastUserText(item.messages)}
                    </button>
                    <span className="truncate">{item.expected ?? "—"}</span>
                    <span className="hidden truncate font-mono text-[11px] md:block">
                      {names.join(", ") || "—"}
                    </span>
                    <span className="hidden text-right md:block">
                      <Ago at={item.at} />
                    </span>
                  </div>
                  {expanded ? (
                    <ItemEditor
                      action="Save"
                      item={item}
                      onClose={() => setOpen(null)}
                      onSave={async (input) =>
                        (await run("save", () =>
                          updateItem(item.id, input),
                        )) !== undefined
                      }
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <Pager
        page={page}
        size={pageSize}
        total={total}
        onChange={(next) => url.set({ page: next })}
      />
    </div>
  );
}
