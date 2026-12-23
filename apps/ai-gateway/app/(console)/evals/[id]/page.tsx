import { ConsolePage, ConsoleSection, ConsoleTitle } from "@repo/console/page";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { RunActions, RunResults, RunTitle } from "@/components/eval-parts";
import { Pairs } from "@/components/pairs";
import { RunFigures, RunLive, RunMeter, RunState } from "@/components/run-live";
import { Ago } from "@/components/time";
import { signedIn } from "@/lib/auth";
import { paramsSummary } from "@/lib/drafts";
import { itemsDone } from "@/lib/eval-progress";
import { parseResultQuery } from "@/lib/eval-query";
import {
  loadCounterpart,
  loadProgress,
  loadResults,
  loadRun,
} from "@/lib/evals";
import { type SearchRecord, toParams } from "@/lib/filters";
import { isLive } from "@/lib/labels";
import { scoreNames, scorerText } from "@/lib/scorers";

export const metadata: Metadata = { title: "Eval" };

const LINK =
  "underline decoration-border underline-offset-4 hover:decoration-accent-strong";

export default async function EvalPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchRecord>;
}) {
  if (!(await signedIn())) return null;
  const { id } = await params;
  const run = await loadRun(id);
  if (!run) notFound();
  const url = toParams(await searchParams);
  const [progress, counterpart, results] = await Promise.all([
    loadProgress(run.id),
    loadCounterpart(run),
    loadResults(run.id, parseResultQuery(url, scoreNames([run.summary]))),
  ]);
  if (!progress) notFound();
  return (
    <RunLive id={run.id} initial={progress}>
      <ConsolePage className="gap-8">
        <ConsoleTitle
          crumbs={[{ href: "/evals", label: "Evals" }]}
          title={<RunTitle id={run.id} name={run.name} />}
          meta={
            <RunState>
              <span>
                <Ago at={run.createdAt} />
              </span>
            </RunState>
          }
          actions={
            <RunActions
              id={run.id}
              name={run.name}
              live={isLive(run.status)}
              counterpart={counterpart}
            />
          }
        >
          <RunMeter />
          {run.error ? (
            <p
              role="alert"
              className="border-l-2 border-status-critical pl-3 text-[13px] text-accent-strong"
            >
              {run.error}
            </p>
          ) : null}
        </ConsoleTitle>
        <div className="grid gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <RunFigures />
          <Pairs
            items={[
              {
                label: "Dataset",
                value: (
                  <Link href={`/datasets/${run.datasetId}`} className={LINK}>
                    {run.datasetName}
                  </Link>
                ),
              },
              {
                label: "Model",
                value: (
                  <span className="font-mono text-xs">
                    <Link
                      href={`/models/${encodeURIComponent(run.modelId)}`}
                      className={LINK}
                    >
                      {run.modelId}
                    </Link>
                    {run.modelRevision ? ` r${run.modelRevision}` : null}
                  </span>
                ),
              },
              {
                label: "Prompt",
                value: run.promptId ? (
                  <Link
                    href={`/prompts/${run.promptId}?version=${run.promptVersion}`}
                    className={LINK}
                  >
                    {run.promptName ?? "Deleted"} v{run.promptVersion}
                  </Link>
                ) : (
                  "—"
                ),
              },
              { label: "Params", value: paramsSummary(run.params) || "—" },
              {
                label: "Scorers",
                value: (
                  <span className="flex flex-col">
                    {run.scorers.map((scorer, index) => (
                      <span key={index}>{scorerText(scorer)}</span>
                    ))}
                  </span>
                ),
              },
            ]}
          />
        </div>
        <ConsoleSection label="Results" count={itemsDone(progress)}>
          <RunResults
            runId={run.id}
            names={scoreNames([run.summary])}
            results={results.rows}
            matches={results.total}
            total={itemsDone(progress)}
          />
        </ConsoleSection>
      </ConsolePage>
    </RunLive>
  );
}
