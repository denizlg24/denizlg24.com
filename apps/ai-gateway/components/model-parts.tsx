"use client";

import { ConsoleSection } from "@repo/console/page";
import { SettingList, SettingRow } from "@repo/console/settings";
import { LABEL_CLASS } from "@repo/console/sort-header";
import { TypedConfirm } from "@repo/console/typed-confirm";
import { Button } from "@repo/ui/button";
import { Switch } from "@repo/ui/switch";
import { cn } from "@repo/ui/utils";
import { Copy } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  deleteModel,
  restoreRevision,
  setModelEnabled,
} from "@/app/actions/models";
import { stableJson } from "@/lib/diff";
import { count, duration, exact, percent, rate } from "@/lib/format";
import type { Revision } from "@/lib/models";
import type { RevisionStats } from "@/lib/stats";
import { DiffView } from "./diff-view";
import { head, row } from "./table";
import { Ago } from "./time";
import { useRun } from "./use-run";

export function ModelActions({
  id,
  enabled,
}: {
  id: string;
  enabled: boolean;
}) {
  const { run, pending } = useRun();
  return (
    <>
      <Button asChild variant="ghost" size="icon-sm">
        <Link
          href={`/models/new?from=${encodeURIComponent(id)}`}
          aria-label="New model from this one"
          title="New model from this one"
        >
          <Copy />
        </Link>
      </Button>
      <Switch
        aria-label="Enabled"
        checked={enabled}
        disabled={pending !== null}
        onCheckedChange={(next) =>
          void run("enabled", () => setModelEnabled(id, next))
        }
      />
    </>
  );
}

export function ModelDanger({ id, traces }: { id: string; traces: number }) {
  const router = useRouter();
  const { run, pending } = useRun();
  const [asking, setAsking] = useState(false);
  return (
    <ConsoleSection label="Danger" className="max-w-3xl">
      <SettingList>
        <SettingRow label="Delete" detail={`${exact(traces)} traces stay`}>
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
        title={`Delete ${id}`}
        keyword={id}
        actionLabel="Delete"
        pending={pending !== null}
        onConfirm={async () => {
          const result = await run("delete", () => deleteModel(id), "Deleted");
          if (result !== undefined) router.push("/models");
        }}
      />
    </ConsoleSection>
  );
}

const COLUMNS =
  "grid-cols-[2.5rem_minmax(0,1fr)_4rem_4rem] md:grid-cols-[2.5rem_minmax(0,1fr)_5rem_4.5rem_4.5rem_4.5rem_4.5rem_3rem]";
const MD = "hidden md:block";

/** Every saved configuration with how it performed; one opens into its diff. */
export function Revisions({
  modelId,
  current,
  revisions,
  stats,
}: {
  modelId: string;
  current: number;
  revisions: Revision[];
  stats: RevisionStats[];
}) {
  const { run, pending } = useRun();
  const [open, setOpen] = useState<number | null>(
    revisions[0]?.revision ?? null,
  );
  const [against, setAgainst] = useState<"previous" | "current">("previous");
  const live = revisions.find((entry) => entry.revision === current);
  return (
    <div>
      <div className={head(COLUMNS)}>
        <span className={LABEL_CLASS}>Rev</span>
        <span className={LABEL_CLASS}>Note</span>
        <span className={cn(LABEL_CLASS, MD)}>By</span>
        <span className={cn(LABEL_CLASS, MD, "text-right")}>Reqs</span>
        <span className={cn(LABEL_CLASS, MD, "text-right")}>Errors</span>
        <span className={cn(LABEL_CLASS, "text-right")}>TTFT</span>
        <span className={cn(LABEL_CLASS, "text-right")}>Tok/s</span>
        <span className={cn(LABEL_CLASS, MD, "text-right")}>Age</span>
      </div>
      <ol>
        {revisions.map((entry, index) => {
          const seen = stats.find((stat) => stat.revision === entry.revision);
          const expanded = open === entry.revision;
          const before =
            against === "current" && live ? live : revisions[index + 1];
          return (
            <li key={entry.revision}>
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setOpen(expanded ? null : entry.revision)}
                className={cn(
                  row(COLUMNS, "text-xs text-muted-foreground"),
                  "min-h-10 w-full text-left transition-colors hover:bg-surface/60 focus-visible:bg-surface focus-visible:outline-none",
                )}
              >
                <span className="font-mono text-accent-strong">
                  r{entry.revision}
                </span>
                <span className="truncate text-[13px] text-accent-strong">
                  {entry.note || "—"}
                  {entry.revision === current ? (
                    <span className="ml-2 text-xs text-status-good">live</span>
                  ) : null}
                </span>
                <span className={cn(MD, "truncate")}>{entry.actor}</span>
                <span className={cn(MD, "text-right tabular-nums")}>
                  {count(seen?.requests ?? 0)}
                </span>
                <span className={cn(MD, "text-right tabular-nums")}>
                  {percent(seen?.requests ? seen.errors / seen.requests : null)}
                </span>
                <span className="text-right tabular-nums">
                  {duration(seen?.ttftP50)}
                </span>
                <span className="text-right tabular-nums">
                  {rate(seen?.tokensPerSecond)}
                </span>
                <span className={cn(MD, "text-right")}>
                  <Ago at={entry.at} />
                </span>
              </button>
              {expanded ? (
                <div className="flex flex-col gap-3 border-b border-border/60 py-3">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    {before && before.revision !== entry.revision
                      ? `r${before.revision} → r${entry.revision}`
                      : null}
                    <span className="flex-1" />
                    {entry.revision === current ? null : (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            setAgainst(
                              against === "current" ? "previous" : "current",
                            )
                          }
                        >
                          {against === "current"
                            ? "Against previous"
                            : "Against live"}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={pending !== null}
                          onClick={() =>
                            void run(
                              "restore",
                              () =>
                                restoreRevision(
                                  modelId,
                                  entry.revision,
                                  current,
                                ),
                              `r${entry.revision} restored`,
                            )
                          }
                        >
                          Restore
                        </Button>
                      </>
                    )}
                  </div>
                  <DiffView
                    before={before ? stableJson(before.config) : ""}
                    after={stableJson(entry.config)}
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
