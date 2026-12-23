"use client";

import { ConsoleSection } from "@repo/console/page";
import { scoreInputSchema } from "@repo/llm-core/contract";
import { Button } from "@repo/ui/button";
import { ArrowLeft, ArrowRight, Plus, SquareTerminal, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { addTraces } from "@/app/actions/datasets";
import { cancelRequest, deleteScore, scoreTrace } from "@/app/actions/traces";
import { issueAt, parseNumber } from "@/lib/drafts";
import { score as formatScore } from "@/lib/format";
import type { TraceScore } from "@/lib/traces";
import { ChoiceInput, NameInput, TextInput } from "./form";
import { Ago } from "./time";
import { useRun } from "./use-run";

function typing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.matches("input, textarea, select, [role=combobox]"))
  );
}

/** Newer and older in the list the trace was opened from; `k` and `j` too. */
export function TraceSteps({
  previous,
  next,
}: {
  previous: string | null;
  next: string | null;
}) {
  const router = useRouter();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (typing(event.target) || document.querySelector("[role=dialog]"))
        return;
      const href =
        event.key === "j" ? next : event.key === "k" ? previous : null;
      if (href) router.push(href);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [router, previous, next]);
  const step = (
    href: string | null,
    label: string,
    key: string,
    icon: React.ReactNode,
  ) =>
    href ? (
      <Button asChild variant="ghost" size="icon-sm">
        <Link href={href} aria-label={label} title={`${label} (${key})`}>
          {icon}
        </Link>
      </Button>
    ) : (
      <Button variant="ghost" size="icon-sm" aria-label={label} disabled>
        {icon}
      </Button>
    );
  return (
    <>
      {step(previous, "Previous trace", "k", <ArrowLeft />)}
      {step(next, "Next trace", "j", <ArrowRight />)}
    </>
  );
}

export function CancelButton({ traceId }: { traceId: string }) {
  const { run, pending } = useRun();
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={pending !== null}
      onClick={() =>
        void run("cancel", () => cancelRequest(traceId), "Cancelled")
      }
    >
      <X />
      Cancel
    </Button>
  );
}

export function PlaygroundLink({ traceId }: { traceId: string }) {
  return (
    <Button asChild variant="outline" size="sm">
      <Link href={`/playground?trace=${traceId}`}>
        <SquareTerminal />
        <span className="hidden sm:inline">Playground</span>
      </Link>
    </Button>
  );
}

export function Scores({
  traceId,
  scores,
  names,
}: {
  traceId: string;
  scores: TraceScore[];
  names: string[];
}) {
  const [name, setName] = useState(names[0] ?? "quality");
  const [value, setValue] = useState("1");
  const [comment, setComment] = useState("");
  const { run, pending } = useRun();
  const parsed = scoreInputSchema.safeParse({
    name,
    value: parseNumber(value) ?? Number.NaN,
    comment: comment.trim() || null,
  });
  return (
    <ConsoleSection label="Scores" count={scores.length || undefined}>
      {scores.length > 0 ? (
        <ul className="-mt-1 flex flex-col">
          {scores.map((entry) => (
            <li
              key={entry.id}
              className="group/score flex items-baseline gap-2 border-b border-border/60 py-1.5 text-[13px]"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-accent-strong">
                  {entry.name}
                </span>
                {entry.comment ? (
                  <span className="text-xs break-words text-muted-foreground">
                    {entry.comment}
                  </span>
                ) : null}
              </span>
              <span className="text-xs text-muted-foreground">
                {entry.source} <Ago at={entry.at} />
              </span>
              <span className="w-10 text-right font-medium tabular-nums text-accent-strong">
                {formatScore(entry.value)}
              </span>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Remove ${entry.name}`}
                disabled={pending !== null}
                className="self-center"
                onClick={() =>
                  void run(entry.id, () => deleteScore(traceId, entry.id))
                }
              >
                <X />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="flex flex-col gap-2"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!parsed.success) return;
          const input = parsed.data;
          const saved = await run("score", () => scoreTrace(traceId, input));
          if (saved !== undefined) setComment("");
        }}
      >
        <div className="grid grid-cols-[minmax(0,1fr)_4.5rem] gap-2">
          <NameInput
            label="Score"
            value={[name]}
            known={names}
            accept={(typed) =>
              scoreInputSchema.shape.name.safeParse(typed).success
            }
            onChange={([next]) => {
              if (next) setName(next);
            }}
          />
          <TextInput
            aria-label="Value"
            inputMode="decimal"
            value={value}
            invalid={!parsed.success && issueAt(parsed.error, "value") !== null}
            onChange={(event) => setValue(event.target.value)}
            className="text-right tabular-nums"
          />
        </div>
        <div className="flex gap-2">
          <TextInput
            aria-label="Comment"
            placeholder="Comment"
            value={comment}
            maxLength={2000}
            onChange={(event) => setComment(event.target.value)}
          />
          <Button
            type="submit"
            variant="outline"
            disabled={!parsed.success || pending !== null}
          >
            Score
          </Button>
        </div>
      </form>
    </ConsoleSection>
  );
}

export function AddToDataset({
  traceId,
  datasets,
}: {
  traceId: string;
  datasets: { id: string; name: string; items: number; has: boolean }[];
}) {
  const [dataset, setDataset] = useState(
    datasets.find((entry) => !entry.has)?.id ?? "",
  );
  const { run, pending } = useRun();
  const chosen = datasets.find((entry) => entry.id === dataset);
  return (
    <ConsoleSection
      label="Dataset"
      actions={
        <Button asChild variant="ghost" size="icon-sm">
          <Link href="/datasets/new" aria-label="New dataset">
            <Plus />
          </Link>
        </Button>
      }
    >
      <div className="flex gap-2">
        <ChoiceInput
          label="Dataset"
          value={dataset}
          onChange={setDataset}
          placeholder={datasets.length === 0 ? "No datasets" : "Choose"}
          options={datasets.map((entry) => ({
            value: entry.id,
            label: entry.name,
            hint: entry.has ? "added" : entry.items,
          }))}
        />
        <Button
          variant="outline"
          disabled={!chosen || chosen.has || pending !== null}
          onClick={() =>
            void run("add", () => addTraces(dataset, [traceId]), "Added")
          }
        >
          {chosen?.has ? "Added" : "Add"}
        </Button>
      </div>
    </ConsoleSection>
  );
}
