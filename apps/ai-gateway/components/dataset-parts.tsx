"use client";

import { InlineEdit } from "@repo/console/inline-edit";
import { SettingList, SettingRow } from "@repo/console/settings";
import { TypedConfirm } from "@repo/console/typed-confirm";
import { datasetInputSchema } from "@repo/llm-core/contract";
import { Button } from "@repo/ui/button";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import {
  addItems,
  createDataset,
  deleteDataset,
  updateDataset,
} from "@/app/actions/datasets";
import {
  chunksOf,
  type ItemInput,
  type ParsedLine,
  parseLines,
  withoutItems,
} from "@/lib/dataset-lines";
import type { DatasetRow } from "@/lib/datasets";
import { issueAt } from "@/lib/drafts";
import { exact } from "@/lib/format";
import { lastUserText } from "@/lib/messages";
import { FieldRow, TextArea, TextInput } from "./form";
import { useMarkUsed } from "./fresh-form";
import { commit, useRun } from "./use-run";

function useLines() {
  const [source, setSource] = useState("");
  const [lines, setLines] = useState<ParsedLine[]>([]);
  return {
    source,
    lines,
    set: (text: string) => {
      setSource(text);
      setLines(parseLines(text));
    },
    drop: (stored: ReadonlySet<ItemInput>) => {
      const left = withoutItems(source, lines, stored);
      setSource(left.source);
      setLines(left.lines);
    },
  };
}

/**
 * Sends a pasted set in chunks. When one fails, the stored lines leave the
 * input, so sending again sends the rest; the ids cover the chunk that was
 * stored although its answer never arrived.
 */
function useImport(lines: ReturnType<typeof useLines>) {
  const { run, pending } = useRun();
  const [done, setDone] = useState(0);
  const [left, setLeft] = useState(0);
  const ids = useRef(new WeakMap<ItemInput, string>());
  const idOf = (item: ItemInput) => {
    const known = ids.current.get(item);
    if (known) return known;
    const id = crypto.randomUUID();
    ids.current.set(item, id);
    return id;
  };
  const send = async (datasetId: string): Promise<boolean> => {
    const items = lines.lines.flatMap((line) => (line.item ? [line.item] : []));
    const stored = new Set<ItemInput>();
    setLeft(items.length);
    setDone(0);
    for (const chunk of chunksOf(items)) {
      const result = await run("import", () =>
        addItems(
          datasetId,
          chunk.map((item) => ({ ...item, id: idOf(item) })),
        ),
      );
      if (!result) {
        lines.drop(stored);
        return false;
      }
      for (const item of chunk) stored.add(item);
      setDone(stored.size);
    }
    return true;
  };
  return { send, sending: pending !== null, done, total: left };
}

function ImportProgress({
  sending,
  done,
  total,
}: {
  sending: boolean;
  done: number;
  total: number;
}) {
  if (total === 0 || (!sending && done === 0)) return null;
  return (
    <span role="status" className="text-xs text-muted-foreground tabular-nums">
      {exact(done)} of {exact(total)}
      {sending ? null : " imported"}
    </span>
  );
}

/** Lines as they parse, the broken ones first in the way. */
function LinesInput({
  id,
  source,
  lines,
  disabled,
  onChange,
}: {
  id: string;
  source: string;
  lines: readonly ParsedLine[];
  disabled: boolean;
  onChange: (text: string) => void;
}) {
  const broken = lines.filter((line) => line.issue !== null);
  const good = lines.length - broken.length;
  const preview = lines.flatMap((line) => (line.item ? [line.item] : []));
  return (
    <div className="flex flex-col gap-3">
      <TextArea
        id={id}
        mono
        aria-label="JSONL"
        placeholder={
          '{"input":"…","expected":"…"}\n{"messages":[{"role":"user","content":"…"}],"variables":{},"expected":null}'
        }
        value={source}
        disabled={disabled}
        invalid={broken.length > 0}
        onChange={(event) => onChange(event.target.value)}
        className="max-h-96 min-h-40 whitespace-pre"
      />
      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <input
          type="file"
          aria-label="JSONL file"
          disabled={disabled}
          accept=".jsonl,.ndjson,.json,.txt,application/x-ndjson"
          className="text-xs file:mr-3 file:h-7 file:cursor-pointer file:rounded-md file:border file:border-border file:bg-transparent file:px-2.5 file:text-xs file:text-accent-strong"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            if (file) onChange(await file.text());
          }}
        />
        <span className="flex-1" />
        {lines.length > 0 ? (
          <span role="status" className="tabular-nums">
            {exact(good)} items
            {broken.length > 0 ? (
              <span className="text-status-critical">
                {" "}
                · {exact(broken.length)} broken
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
      {broken.length > 0 ? (
        <ul className="border-t border-border/60 text-xs">
          {broken.slice(0, 8).map((line) => (
            <li
              key={line.line}
              className="flex gap-3 border-b border-border/60 py-1.5"
            >
              <span className="w-14 shrink-0 text-muted-foreground tabular-nums">
                line {line.line}
              </span>
              <span className="text-status-critical">{line.issue}</span>
            </li>
          ))}
        </ul>
      ) : preview.length > 0 ? (
        <ul className="border-t border-border/60 text-xs">
          {preview.slice(0, 5).map((item, index) => (
            <li
              key={index}
              className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-4 border-b border-border/60 py-1.5"
            >
              <span className="truncate text-accent-strong">
                {lastUserText(item.messages)}
              </span>
              <span className="truncate text-muted-foreground">
                {item.expected ?? "—"}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function DatasetForm({ names }: { names: string[] }) {
  const id = useId();
  const router = useRouter();
  const { run, pending } = useRun();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const lines = useLines();
  const upload = useImport(lines);
  const markUsed = useMarkUsed();
  const [created, setCreated] = useState<string | null>(null);
  const parsed = datasetInputSchema.safeParse({ name, description });
  const issue = created
    ? null
    : names.includes(name)
      ? "Already a dataset"
      : issueAt(parsed.error, "name");
  const items = lines.lines.flatMap((line) => (line.item ? [line.item] : []));
  const broken = items.length !== lines.lines.length;
  return (
    <form
      className="flex max-w-3xl flex-col gap-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!parsed.success || issue || broken) return;
        let target = created;
        if (!target) {
          const dataset = await run("create", () => createDataset(parsed.data));
          if (!dataset) return;
          target = dataset.id;
          setCreated(target);
        }
        if (!(await upload.send(target))) return;
        markUsed();
        router.push(`/datasets/${target}`);
      }}
    >
      <FieldRow label="Name" htmlFor={`${id}-name`} issue={name ? issue : null}>
        <TextInput
          id={`${id}-name`}
          autoFocus
          mono
          disabled={created !== null}
          value={name}
          invalid={name !== "" && issue !== null}
          onChange={(event) => setName(event.target.value)}
        />
      </FieldRow>
      <FieldRow label="Description" htmlFor={`${id}-description`}>
        <TextInput
          id={`${id}-description`}
          disabled={created !== null}
          value={description}
          maxLength={500}
          onChange={(event) => setDescription(event.target.value)}
        />
      </FieldRow>
      <FieldRow label="Items" htmlFor={`${id}-lines`}>
        <LinesInput
          id={`${id}-lines`}
          source={lines.source}
          lines={lines.lines}
          disabled={upload.sending}
          onChange={lines.set}
        />
      </FieldRow>
      <div className="flex flex-wrap items-center gap-2 sm:pl-[11.5rem]">
        <Button
          type="submit"
          disabled={
            issue !== null || broken || pending !== null || upload.sending
          }
        >
          {created ? `Import ${exact(items.length)}` : "Create dataset"}
        </Button>
        <Button asChild variant="ghost">
          <Link href={created ? `/datasets/${created}` : "/datasets"}>
            {created ? "Open" : "Cancel"}
          </Link>
        </Button>
        <ImportProgress {...upload} />
      </div>
    </form>
  );
}

export function DatasetImport({ datasetId }: { datasetId: string }) {
  const id = useId();
  const router = useRouter();
  const lines = useLines();
  const upload = useImport(lines);
  const markUsed = useMarkUsed();
  const items = lines.lines.flatMap((line) => (line.item ? [line.item] : []));
  const broken = lines.lines.length - items.length;
  return (
    <form
      className="flex max-w-3xl flex-col gap-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!(await upload.send(datasetId))) return;
        markUsed();
        router.push(`/datasets/${datasetId}`);
      }}
    >
      <LinesInput
        id={id}
        source={lines.source}
        lines={lines.lines}
        disabled={upload.sending}
        onChange={lines.set}
      />
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={items.length === 0 || upload.sending}>
          {broken > 0
            ? `Import ${exact(items.length)}, skip ${exact(broken)}`
            : items.length > 0
              ? `Import ${exact(items.length)}`
              : "Import"}
        </Button>
        <ImportProgress {...upload} />
      </div>
    </form>
  );
}

export function DatasetSettings({
  dataset,
  names,
}: {
  dataset: DatasetRow;
  names: string[];
}) {
  const router = useRouter();
  const { run, pending } = useRun();
  const [asking, setAsking] = useState(false);
  const shape = datasetInputSchema.shape;
  return (
    <div className="max-w-3xl">
      <SettingList>
        <SettingRow label="Name">
          <InlineEdit
            className="max-w-none"
            label="name"
            mono
            value={dataset.name}
            validate={(draft) =>
              names.includes(draft)
                ? "Already a dataset"
                : (shape.name.safeParse(draft).error?.issues[0]?.message ??
                  null)
            }
            onCommit={(name) => commit(updateDataset(dataset.id, { name }))}
          />
        </SettingRow>
        <SettingRow label="Description">
          <InlineEdit
            className="max-w-none sm:max-w-md"
            label="description"
            value={dataset.description}
            validate={(draft) =>
              shape.description.safeParse(draft).error?.issues[0]?.message ??
              null
            }
            onCommit={(description) =>
              commit(updateDataset(dataset.id, { description }))
            }
          />
        </SettingRow>
        <SettingRow
          label="Delete"
          detail={`${exact(dataset.items)} items, ${exact(dataset.runs)} evals`}
        >
          <Button
            size="sm"
            variant="destructive"
            onClick={() => setAsking(true)}
          >
            Delete
          </Button>
        </SettingRow>
      </SettingList>
      <TypedConfirm
        open={asking}
        onOpenChange={setAsking}
        title={`Delete ${dataset.name}`}
        keyword={dataset.name}
        actionLabel="Delete"
        pending={pending !== null}
        onConfirm={async () => {
          const result = await run(
            "delete",
            () => deleteDataset(dataset.id),
            "Deleted",
          );
          if (result !== undefined) router.push("/datasets");
        }}
      >
        <p>
          {exact(dataset.items)} items and {exact(dataset.runs)} evals go with
          it.
        </p>
      </TypedConfirm>
    </div>
  );
}
