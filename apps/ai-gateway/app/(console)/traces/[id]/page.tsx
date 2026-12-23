import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  EmptyLine,
  Figures,
  MetaDot,
} from "@repo/console/page";
import { CopyButton } from "@repo/ui/copy-button";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { type ReactNode, Suspense } from "react";
import { Conversation } from "@/components/conversation";
import { PageRefresh } from "@/components/page-refresh";
import { Pairs } from "@/components/pairs";
import { RawBody } from "@/components/raw-body";
import { ChartsSkeleton } from "@/components/skeletons";
import { StatusLine } from "@/components/status";
import { Ago, Moment } from "@/components/time";
import {
  AddToDataset,
  CancelButton,
  PlaygroundLink,
  Scores,
  TraceSteps,
} from "@/components/trace-actions";
import { Waterfall } from "@/components/waterfall";
import { signedIn } from "@/lib/auth";
import {
  clipConversation,
  outputMessage,
  requestMessages,
} from "@/lib/conversation";
import { datasetsOf, loadDatasets } from "@/lib/datasets";
import { filterQuery, type SearchRecord, toParams } from "@/lib/filters";
import {
  count,
  duration,
  exact,
  percent,
  rate,
  tokensPerSecond,
  usd,
} from "@/lib/format";
import { ENDPOINT_PATH, isLive, SOURCE_LABEL } from "@/lib/labels";
import { loadPrompt } from "@/lib/prompts";
import { loadAnswer, loadRequest } from "@/lib/requests";
import {
  loadNeighbours,
  loadScoreNames,
  loadScores,
  loadSpans,
  loadTrace,
  type TraceDetail,
} from "@/lib/traces";

export const metadata: Metadata = { title: "Trace" };

const LINK =
  "underline decoration-border underline-offset-4 hover:decoration-accent-strong";

async function Steps({ id, params }: { id: string; params: URLSearchParams }) {
  const { previous, next } = await loadNeighbours(id, params, Date.now());
  const query = filterQuery(params);
  return (
    <TraceSteps
      previous={previous && `/traces/${previous}${query}`}
      next={next && `/traces/${next}${query}`}
    />
  );
}

async function Timeline({ trace }: { trace: TraceDetail }) {
  const spans = await loadSpans(trace.id);
  if (spans.length === 0) return null;
  return (
    <ConsoleSection label="Timeline">
      <Waterfall
        spans={spans}
        total={trace.durationMs ?? 0}
        ttft={trace.ttftMs}
      />
    </ConsoleSection>
  );
}

async function Body({ trace }: { trace: TraceDetail }) {
  const [stored, answer] = await Promise.all([
    loadRequest(trace.id),
    loadAnswer(trace.id),
  ]);
  if (!stored || !answer)
    return (
      <ConsoleSection label="Conversation">
        <EmptyLine
          label={isLive(trace.status) ? "Not stored yet" : "Not stored"}
        />
      </ConsoleSection>
    );
  const conversation = clipConversation(requestMessages(stored.request));
  return (
    <>
      <ConsoleSection
        label="Conversation"
        count={conversation.messages.length + conversation.hidden}
      >
        <Conversation
          traceId={trace.id}
          messages={conversation.messages}
          hidden={conversation.hidden}
          clipped={conversation.clipped}
          output={outputMessage({ ...answer, outputText: stored.outputText })}
        />
      </ConsoleSection>
      <RawBody traceId={trace.id} hasResponse={answer.hasResponse} />
    </>
  );
}

function scalar(value: unknown): string {
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

async function Rail({ trace }: { trace: TraceDetail }) {
  const [scores, names, datasets, member, prompt] = await Promise.all([
    loadScores(trace.id),
    loadScoreNames(),
    loadDatasets(),
    datasetsOf(trace.id),
    trace.promptId ? loadPrompt(trace.promptId) : null,
  ]);
  const facts: { label: string; value: ReactNode }[] = [
    {
      label: "Key",
      value: trace.keyId ? (
        <Link href={`/keys/${trace.keyId}`} className={LINK}>
          {trace.keyName}
        </Link>
      ) : (
        trace.keyName
      ),
    },
    {
      label: "Model",
      value: (
        <span className="font-mono text-xs">
          <Link
            href={`/models/${encodeURIComponent(trace.modelId)}`}
            className={LINK}
          >
            {trace.modelId}
          </Link>
          {trace.modelRevision ? ` r${trace.modelRevision}` : null}
        </span>
      ),
    },
    {
      label: "Endpoint",
      value: (
        <span className="font-mono text-xs">
          {ENDPOINT_PATH[trace.endpoint]}
          {trace.stream ? " · stream" : ""}
        </span>
      ),
    },
    ...(trace.sessionId
      ? [
          {
            label: "Session",
            value: (
              <Link
                href={`/sessions/${encodeURIComponent(trace.sessionId)}`}
                className={`${LINK} font-mono text-xs break-all`}
              >
                {trace.sessionId}
              </Link>
            ),
          },
        ]
      : []),
    ...(trace.userId
      ? [
          {
            label: "User",
            value: (
              <Link
                href={`/traces?user=${encodeURIComponent(trace.userId)}`}
                className={`${LINK} font-mono text-xs break-all`}
              >
                {trace.userId}
              </Link>
            ),
          },
        ]
      : []),
    ...(trace.promptId
      ? [
          {
            label: "Prompt",
            value: (
              <Link href={`/prompts/${trace.promptId}`} className={LINK}>
                {prompt?.name ?? "Deleted"}
                {trace.promptVersion ? ` v${trace.promptVersion}` : ""}
              </Link>
            ),
          },
        ]
      : []),
    ...(trace.evalRunId
      ? [
          {
            label: "Eval",
            value: (
              <Link href={`/evals/${trace.evalRunId}`} className={LINK}>
                Run
              </Link>
            ),
          },
        ]
      : []),
    ...(trace.tags.length > 0
      ? [
          {
            label: "Tags",
            value: (
              <span className="flex flex-wrap justify-end gap-x-2">
                {trace.tags.map((tag) => (
                  <Link
                    key={tag}
                    href={`/traces?tag=${encodeURIComponent(tag)}`}
                    className={LINK}
                  >
                    {tag}
                  </Link>
                ))}
              </span>
            ),
          },
        ]
      : []),
    { label: "Finish", value: trace.finishReason ?? "—" },
    {
      label: "Client",
      value: (
        <span className="text-xs break-words">
          {trace.userAgent ?? "—"}
          {trace.clientIp ? (
            <span className="block font-mono text-muted-foreground">
              {trace.clientIp}
            </span>
          ) : null}
        </span>
      ),
    },
  ];
  const usage = [
    { label: "Input", value: exact(trace.promptTokens) },
    { label: "Cached", value: exact(trace.cachedTokens) },
    { label: "Output", value: exact(trace.completionTokens) },
    { label: "Queue", value: duration(trace.queueMs) },
    { label: "Prompt", value: duration(trace.promptMs) },
    { label: "Generation", value: duration(trace.predictedMs) },
    {
      label: "Prompt speed",
      value: `${rate(
        tokensPerSecond(
          (trace.promptTokens ?? 0) - (trace.cachedTokens ?? 0),
          trace.promptMs,
        ),
      )} tok/s`,
    },
    {
      label: "Draft accepted",
      value: trace.draftTokens
        ? `${percent((trace.draftAccepted ?? 0) / trace.draftTokens)} of ${exact(trace.draftTokens)}`
        : "—",
    },
  ].map((item) => ({
    ...item,
    value: <span className="tabular-nums">{item.value}</span>,
  }));
  const pairs = (record: { [key: string]: unknown } | null) =>
    Object.entries(record ?? {}).map(([label, value]) => ({
      label,
      value: (
        <span className="font-mono text-xs break-all">{scalar(value)}</span>
      ),
    }));
  const params = pairs(trace.params);
  const metadata = pairs(trace.metadata);
  return (
    <aside className="flex min-w-0 flex-col gap-8">
      <Scores traceId={trace.id} scores={scores} names={names} />
      <AddToDataset
        traceId={trace.id}
        datasets={datasets.map(({ id, name, items }) => ({
          id,
          name,
          items,
          has: member.has(id),
        }))}
      />
      <ConsoleSection label="Request">
        <Pairs items={facts} />
      </ConsoleSection>
      <ConsoleSection label="Usage">
        <Pairs items={usage} />
      </ConsoleSection>
      {params.length > 0 ? (
        <ConsoleSection label="Params">
          <Pairs items={params} />
        </ConsoleSection>
      ) : null}
      {metadata.length > 0 ? (
        <ConsoleSection label="Metadata">
          <Pairs items={metadata} />
        </ConsoleSection>
      ) : null}
    </aside>
  );
}

export default async function TracePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchRecord>;
}) {
  if (!(await signedIn())) return null;
  const { id } = await params;
  const trace = await loadTrace(id);
  if (!trace) notFound();
  const query = toParams(await searchParams);
  const live = isLive(trace.status);
  return (
    <ConsolePage width="wide" className="gap-8">
      <PageRefresh every={2_000} enabled={live} />
      <ConsoleTitle
        crumbs={[{ href: `/traces${filterQuery(query)}`, label: "Traces" }]}
        title={
          <span className="line-clamp-2 text-2xl">
            {trace.inputPreview.slice(0, 140) || trace.keyName}
          </span>
        }
        meta={
          <>
            <StatusLine status={trace.status} />
            {trace.httpStatus ? <span>{trace.httpStatus}</span> : null}
            <MetaDot />
            <span>{SOURCE_LABEL[trace.source]}</span>
            <MetaDot />
            <Moment at={trace.startedAt} style="full" />
            <span>
              (<Ago at={trace.startedAt} />)
            </span>
            <MetaDot />
            <span className="flex min-w-0 items-center">
              <span className="truncate">{trace.id}</span>
              <CopyButton
                value={trace.id}
                label="Copy the trace id"
                className="-my-1.5"
              />
            </span>
          </>
        }
        actions={
          <>
            {live ? <CancelButton traceId={trace.id} /> : null}
            {live ? null : <PlaygroundLink traceId={trace.id} />}
            <Suspense fallback={<span className="w-[3.75rem]" />}>
              <Steps id={trace.id} params={query} />
            </Suspense>
          </>
        }
      >
        {trace.errorMessage || trace.errorType ? (
          <p
            role="alert"
            className="border-l-2 border-status-critical pl-3 text-[13px] break-words text-accent-strong"
          >
            <span className="font-mono text-xs text-status-critical">
              {trace.errorType}
            </span>{" "}
            {trace.errorMessage}
          </p>
        ) : null}
      </ConsoleTitle>
      <Figures
        figures={[
          { label: "Duration", value: duration(trace.durationMs) },
          {
            label: "First token",
            value: duration(trace.ttftMs),
            detail: trace.queueMs ? `${duration(trace.queueMs)} queued` : null,
          },
          {
            label: "Tokens/s",
            value: rate(
              tokensPerSecond(trace.completionTokens, trace.predictedMs),
            ),
          },
          {
            label: "Input",
            value: count(trace.promptTokens),
            detail: trace.promptTokens
              ? `${percent((trace.cachedTokens ?? 0) / trace.promptTokens)} cached`
              : null,
          },
          { label: "Output", value: count(trace.completionTokens) },
          { label: "Hosted cost", value: usd(trace.cost) },
        ]}
      />
      <div className="grid gap-x-12 gap-y-10 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-8">
          <Suspense>
            <Timeline trace={trace} />
          </Suspense>
          <Suspense fallback={<ChartsSkeleton count={2} />}>
            <Body trace={trace} />
          </Suspense>
        </div>
        <Suspense>
          <Rail trace={trace} />
        </Suspense>
      </div>
    </ConsolePage>
  );
}
