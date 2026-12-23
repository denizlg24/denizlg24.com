"use client";

import { Figures, MetaDot } from "@repo/console/page";
import { Meter } from "@repo/ui/meter";
import { useRouter } from "next/navigation";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { itemsDone, shareDone } from "@/lib/eval-progress";
import type { RunProgress } from "@/lib/evals";
import { duration, score } from "@/lib/format";
import { isLive } from "@/lib/labels";
import { scoreNames } from "@/lib/scorers";
import { RunStatusLine } from "./status";

const POLL_MS = 2_000;
const ROWS_MS = 10_000;

const ProgressContext = createContext<RunProgress | null>(null);

function useProgress(): RunProgress {
  const progress = useContext(ProgressContext);
  if (!progress) throw new Error("Outside RunLive");
  return progress;
}

/** Counts a run on by itself; the page with its rows is read again far less often. */
export function RunLive({
  id,
  initial,
  children,
}: {
  id: string;
  initial: RunProgress;
  children: ReactNode;
}) {
  const router = useRouter();
  const [seen, setSeen] = useState({ initial, progress: initial });
  const progress = seen.initial === initial ? seen.progress : initial;
  const live = isLive(progress.status);
  const rows = useRef({ at: 0, done: itemsDone(initial) });

  const receive = useEffectEvent((next: RunProgress) => {
    setSeen({ initial, progress: next });
    const done = itemsDone(next);
    const due =
      done !== rows.current.done && Date.now() - rows.current.at > ROWS_MS;
    if (isLive(next.status) && !due) return;
    rows.current = { at: Date.now(), done };
    router.refresh();
  });

  useEffect(() => {
    if (!live) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (document.visibilityState === "visible")
        try {
          const response = await fetch(`/api/evals/${id}/progress`, {
            signal: controller.signal,
          });
          if (response.ok) {
            const next: RunProgress = await response.json();
            if (!controller.signal.aborted) receive(next);
          }
        } catch {
          // The next beat asks again.
        }
      if (!controller.signal.aborted) timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [id, live]);

  return <ProgressContext value={progress}>{children}</ProgressContext>;
}

export function RunState({ children }: { children: ReactNode }) {
  const { status, startedAt, finishedAt, leftMs } = useProgress();
  return (
    <>
      <RunStatusLine status={status} />
      <MetaDot />
      {children}
      {startedAt !== null && finishedAt !== null ? (
        <>
          <MetaDot />
          <span>took {duration(finishedAt - startedAt)}</span>
        </>
      ) : null}
      {leftMs === null ? null : (
        <>
          <MetaDot />
          <span className="tabular-nums">{duration(leftMs)} left</span>
        </>
      )}
    </>
  );
}

export function RunMeter() {
  const progress = useProgress();
  return isLive(progress.status) ? (
    <Meter className="h-0.5" value={shareDone(progress)} />
  ) : null;
}

export function RunFigures() {
  const progress = useProgress();
  const { total, failed, summary, median } = progress;
  const done = itemsDone(progress);
  return (
    <Figures
      figures={[
        {
          label: "Items",
          value: done === total ? done : `${done}/${total}`,
          detail: failed > 0 ? `${failed} failed` : null,
        },
        ...scoreNames([summary]).map((name) => ({
          label: name.replace(/^judge: /, "").replaceAll("_", " "),
          value: score(summary[name]),
        })),
        { label: "Duration", value: duration(median) },
      ]}
    />
  );
}
