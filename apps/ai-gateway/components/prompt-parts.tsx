"use client";

import { InlineEdit } from "@repo/console/inline-edit";
import { SettingList, SettingRow } from "@repo/console/settings";
import { LABEL_CLASS } from "@repo/console/sort-header";
import { TypedConfirm } from "@repo/console/typed-confirm";
import { promptInputSchema } from "@repo/llm-core/contract";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import {
  archivePrompt,
  deletePrompt,
  promotePrompt,
  updatePrompt,
} from "@/app/actions/prompts";
import { promptText } from "@/lib/diff";
import { count, duration, percent, score, usd } from "@/lib/format";
import type { RunStatus } from "@/lib/labels";
import { promptRemoval } from "@/lib/prompt-removal";
import type { PromptRow, PromptUse, PromptVersion } from "@/lib/prompts";
import { DiffView } from "./diff-view";
import { ChoiceInput } from "./form";
import { head, row } from "./table";
import { Ago } from "./time";
import { commit, useRun } from "./use-run";

export function PromoteButton({
  promptId,
  version,
  production,
}: {
  promptId: string;
  version: number;
  production: number | null;
}) {
  const { run, pending } = useRun();
  return (
    <Button
      size="sm"
      disabled={pending !== null}
      onClick={() =>
        void run(
          "promote",
          () => promotePrompt(promptId, version, production),
          `v${version} is production`,
        )
      }
    >
      Promote v{version}
    </Button>
  );
}

const COLUMNS =
  "grid-cols-[2.5rem_minmax(0,1fr)_4rem_3rem] md:grid-cols-[2.5rem_minmax(0,1fr)_4.5rem_4.5rem_4.5rem_4.5rem_4rem_3rem]";
const MD = "hidden md:block";

/** Every version with its traffic; one opens into its diff against another. */
export function PromptVersions({
  prompt,
  versions,
  use,
}: {
  prompt: PromptRow;
  versions: PromptVersion[];
  use: PromptUse[];
}) {
  const { run, pending } = useRun();
  const [open, setOpen] = useState<number | null>(versions[0]?.version ?? null);
  const [against, setAgainst] = useState<number | null>(null);
  return (
    <div>
      <div className={head(COLUMNS)}>
        <span className={LABEL_CLASS}>Ver</span>
        <span className={LABEL_CLASS}>Note</span>
        <span className={cn(LABEL_CLASS, "text-right")}>Reqs 30d</span>
        <span className={cn(LABEL_CLASS, MD, "text-right")}>Errors</span>
        <span className={cn(LABEL_CLASS, MD, "text-right")}>Time</span>
        <span className={cn(LABEL_CLASS, MD, "text-right")}>Cost</span>
        <span className={cn(LABEL_CLASS, MD, "text-right")}>Score</span>
        <span className={cn(LABEL_CLASS, "text-right")}>Age</span>
      </div>
      <ol>
        {versions.map((entry, index) => {
          const seen = use.find((stat) => stat.version === entry.version);
          const expanded = open === entry.version;
          const production = entry.version === prompt.productionVersion;
          const before =
            versions.find((other) => other.version === against) ??
            versions[index + 1];
          return (
            <li key={entry.version}>
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => {
                  setOpen(expanded ? null : entry.version);
                  setAgainst(null);
                }}
                className={cn(
                  row(COLUMNS, "text-xs text-muted-foreground"),
                  "min-h-10 w-full text-left transition-colors hover:bg-surface/60 focus-visible:bg-surface focus-visible:outline-none",
                )}
              >
                <span className="font-mono text-accent-strong">
                  v{entry.version}
                </span>
                <span className="truncate text-[13px] text-accent-strong">
                  {entry.note || "—"}
                  {production ? (
                    <span className="ml-2 text-xs text-status-good">
                      production
                    </span>
                  ) : null}
                </span>
                <span className="text-right tabular-nums">
                  {count(seen?.requests ?? 0)}
                </span>
                <span className={cn(MD, "text-right tabular-nums")}>
                  {percent(seen?.requests ? seen.errors / seen.requests : null)}
                </span>
                <span className={cn(MD, "text-right tabular-nums")}>
                  {duration(seen?.durationP50)}
                </span>
                <span className={cn(MD, "text-right tabular-nums")}>
                  {seen ? usd(seen.cost) : "—"}
                </span>
                <span className={cn(MD, "text-right tabular-nums")}>
                  {score(seen?.score)}
                </span>
                <span className="text-right">
                  <Ago at={entry.at} />
                </span>
              </button>
              {expanded ? (
                <div className="flex flex-col gap-3 border-b border-border/60 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <ChoiceInput
                      label="Compare with"
                      className="h-7 w-32"
                      value={before ? String(before.version) : ""}
                      placeholder="Nothing"
                      options={versions
                        .filter((other) => other.version !== entry.version)
                        .map((other) => ({
                          value: String(other.version),
                          label: `v${other.version}`,
                          hint: other.note.slice(0, 30),
                        }))}
                      onChange={(value) => setAgainst(Number(value))}
                    />
                    <span className="text-xs text-muted-foreground">
                      → v{entry.version}
                    </span>
                    <span className="flex-1" />
                    <Button asChild variant="ghost" size="sm">
                      <Link
                        href={`/traces?range=30d&prompt=${prompt.id}&version=${entry.version}`}
                      >
                        Traces
                      </Link>
                    </Button>
                    <Button asChild variant="ghost" size="sm">
                      <Link
                        href={`/prompts/${prompt.id}?version=${entry.version}`}
                      >
                        Edit from here
                      </Link>
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={pending !== null}
                      onClick={() =>
                        void run(
                          "promote",
                          () =>
                            promotePrompt(
                              prompt.id,
                              production ? null : entry.version,
                              prompt.productionVersion,
                            ),
                          production
                            ? "Nothing in production"
                            : `v${entry.version} is production`,
                        )
                      }
                    >
                      {production ? "Demote" : "Promote"}
                    </Button>
                  </div>
                  <DiffView
                    before={before ? promptText(before) : ""}
                    after={promptText(entry)}
                  />
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function PromptSettings({
  prompt,
  names,
  runs,
}: {
  prompt: PromptRow;
  names: string[];
  runs: { status: RunStatus; n: number }[];
}) {
  const router = useRouter();
  const { run, pending } = useRun();
  const [asking, setAsking] = useState(false);
  const shape = promptInputSchema.shape;
  const archived = prompt.archivedAt !== null;
  const removal = promptRemoval(runs.map((entry) => entry.status));
  const evals = runs.reduce((sum, entry) => sum + entry.n, 0);
  return (
    <div className="max-w-3xl">
      <SettingList>
        <SettingRow label="Name">
          <InlineEdit
            className="max-w-none"
            label="name"
            mono
            value={prompt.name}
            validate={(draft) =>
              names.includes(draft)
                ? "Already a prompt"
                : (shape.name.safeParse(draft).error?.issues[0]?.message ??
                  null)
            }
            onCommit={(name) => commit(updatePrompt(prompt.id, { name }))}
          />
        </SettingRow>
        <SettingRow label="Description">
          <InlineEdit
            className="max-w-none sm:max-w-md"
            label="description"
            value={prompt.description}
            validate={(draft) =>
              shape.description.safeParse(draft).error?.issues[0]?.message ??
              null
            }
            onCommit={(description) =>
              commit(updatePrompt(prompt.id, { description }))
            }
          />
        </SettingRow>
        <SettingRow label="Archive">
          <Button
            size="sm"
            variant="outline"
            disabled={pending !== null}
            onClick={() =>
              void run("archive", () => archivePrompt(prompt.id, !archived))
            }
          >
            {archived ? "Restore" : "Archive"}
          </Button>
        </SettingRow>
        <SettingRow
          label="Delete"
          detail={
            removal === "refuse"
              ? "An eval is using it"
              : removal === "archive"
                ? `Kept for ${evals} ${evals === 1 ? "eval" : "evals"}`
                : null
          }
        >
          <Button
            size="sm"
            variant="destructive"
            disabled={removal !== "delete"}
            onClick={() => setAsking(true)}
          >
            Delete
          </Button>
        </SettingRow>
      </SettingList>
      <TypedConfirm
        open={asking}
        onOpenChange={setAsking}
        title={`Delete ${prompt.name}`}
        keyword={prompt.name}
        actionLabel="Delete"
        pending={pending !== null}
        onConfirm={async () => {
          const result = await run("delete", () => deletePrompt(prompt.id));
          if (!result) return;
          toast.success(result.archived ? "Archived" : "Deleted");
          router.push("/prompts");
        }}
      />
    </div>
  );
}
