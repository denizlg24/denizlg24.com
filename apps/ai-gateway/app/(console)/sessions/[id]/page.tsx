import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  Figures,
  MetaDot,
} from "@repo/console/page";
import { CopyButton } from "@repo/ui/copy-button";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ContextChart } from "@/components/context-chart";
import { PageRefresh } from "@/components/page-refresh";
import { SessionTimeline } from "@/components/session-timeline";
import { SessionTurns } from "@/components/session-turns";
import { Moment } from "@/components/time";
import { signedIn } from "@/lib/auth";
import { count, duration, exact, percent, usd } from "@/lib/format";
import { firstTurnNumber } from "@/lib/session-query";
import { loadSession, loadSessionTotals } from "@/lib/sessions";

export const metadata: Metadata = { title: "Session" };

export default async function SessionPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!(await signedIn())) return null;
  const id = decodeURIComponent((await params).id);
  const [turns, totals] = await Promise.all([
    loadSession(id),
    loadSessionTotals(id),
  ]);
  if (!totals) notFound();
  const { opening, input } = totals;
  const from = firstTurnNumber(totals.turns, turns.length);
  const cut = from > 1 ? `newest ${turns.length}` : null;
  return (
    <ConsolePage className="gap-8">
      <PageRefresh every={3_000} enabled={totals.live > 0} />
      <ConsoleTitle
        crumbs={[{ href: "/sessions", label: "Sessions" }]}
        title={
          <span className="line-clamp-2 text-2xl">
            {opening.preview.slice(0, 140) || opening.keyName}
          </span>
        }
        meta={
          <>
            {opening.keyId ? (
              <Link
                href={`/keys/${opening.keyId}`}
                className="hover:text-accent-strong"
              >
                {opening.keyName}
              </Link>
            ) : (
              <span>{opening.keyName}</span>
            )}
            <MetaDot />
            <span>{totals.models.join(", ")}</span>
            <MetaDot />
            <Moment at={totals.first} />
            <span>–</span>
            <Moment at={totals.last} />
            <MetaDot />
            <span className="flex min-w-0 items-center">
              <span className="truncate">{id}</span>
              <CopyButton
                value={id}
                label="Copy the session id"
                className="-my-1.5"
              />
            </span>
          </>
        }
      />
      <Figures
        figures={[
          {
            label: "Turns",
            value: exact(totals.turns),
            detail: totals.failed > 0 ? `${totals.failed} failed` : null,
          },
          {
            label: "Input",
            value: count(input),
            detail: input ? `${percent(totals.cached / input)} cached` : null,
          },
          {
            label: "Output",
            value: count(totals.output),
          },
          { label: "Hosted cost", value: usd(totals.cost) },
          {
            label: "Working",
            value: duration(totals.busy),
            detail: `of ${duration(totals.end - totals.first)}`,
          },
          {
            label: "Tool calls",
            value: count(totals.toolCalls),
            detail: totals.tools
              .map(({ name, n }) => `${name} ${exact(n)}`)
              .join(" · "),
          },
        ]}
      />
      <ConsoleSection label="Timeline" count={cut}>
        <SessionTimeline turns={turns} />
      </ConsoleSection>
      <ConsoleSection
        label="Context"
        count={cut}
        actions={
          <span className="flex gap-3 text-[11px] text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="size-2 rounded-[2px] bg-series-1" />
              Cached
            </span>
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="size-2 rounded-[2px] bg-series-2" />
              Input
            </span>
          </span>
        }
      >
        <ContextChart turns={turns} from={from} />
      </ConsoleSection>
      <ConsoleSection label="Turns" count={cut ?? turns.length}>
        <SessionTurns sessionId={id} turns={turns} from={from} />
      </ConsoleSection>
    </ConsolePage>
  );
}
