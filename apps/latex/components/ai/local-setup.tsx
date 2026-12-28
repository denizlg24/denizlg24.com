"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { CheckIcon, CopyIcon, OutIcon } from "@/components/icons";
import { choose, type Job, useChoice } from "@/lib/ai/choice";
import {
  allowCommand,
  currentSystem,
  findOllama,
  type OllamaState,
  pullModel,
  SUGGESTED_LOCAL,
  type System,
} from "@/lib/ai/ollama";
import { messageOf } from "@/lib/api";

const SYSTEMS: { id: System; name: string; restart: string }[] = [
  {
    id: "mac",
    name: "Mac",
    restart: "Quit Ollama from the menu bar and open it again.",
  },
  {
    id: "windows",
    name: "Windows",
    restart: "Quit Ollama from the system tray and open it again.",
  },
  { id: "linux", name: "Linux", restart: "" },
];

/** How far along each answer from Ollama puts them. */
const REACHED: Record<OllamaState["kind"], number> = {
  blocked: 0,
  denied: 0,
  absent: 0,
  closed: 1,
  empty: 2,
  ready: 3,
};

const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

export function LocalSetup({ job, onDone }: { job: Job; onDone: () => void }) {
  const [state, setState] = useState<OllamaState | null>(null);
  const reached = state ? REACHED[state.kind] : -1;

  // Each step finishes outside this page, so the page watches for it.
  const look = useCallback(async () => setState(await findOllama()), []);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watch = async () => {
      const next = await findOllama();
      if (!live) return;
      setState(next);
      if (next.kind !== "ready" && next.kind !== "blocked")
        timer = setTimeout(watch, 2_000);
    };
    void watch();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);

  if (state?.kind === "blocked")
    return (
      <>
        <h3>Ollama</h3>
        <p>
          Safari does not let websites reach programs on your computer. Open
          this page in Chrome, Edge or Firefox to use a model of your own.
        </p>
      </>
    );
  if (state?.kind === "denied")
    return (
      <>
        <h3>Ollama</h3>
        <p>
          Your browser is set to keep this site away from your computer. Open
          the site settings next to the address, and allow access to apps on
          this device.
        </p>
      </>
    );

  return (
    <>
      <h3>Ollama</h3>
      <p>
        Runs a model on this computer. Free, and your text stays here.
        {!state && " If your browser asks to reach your device, allow it."}
      </p>
      <ol className="path">
        <Step at={0} reached={reached} title="Install Ollama">
          <a
            className="button"
            href="https://ollama.com/download"
            target="_blank"
            rel="noreferrer"
          >
            Download Ollama <OutIcon />
          </a>
          <Waiting>Waiting for it to start</Waiting>
        </Step>
        <Step at={1} reached={reached} title="Let this site use it">
          <Allow />
        </Step>
        <Step at={2} reached={reached} title="Choose a model" stay>
          <Models job={job} state={state} onPulled={look} onDone={onDone} />
        </Step>
      </ol>
    </>
  );
}

function Step({
  at,
  reached,
  title,
  stay = false,
  children,
}: {
  at: number;
  reached: number;
  title: string;
  /** Stays open once reached, instead of folding away as done. */
  stay?: boolean;
  children: React.ReactNode;
}) {
  const done = reached > at;
  const current = reached === at;
  return (
    <li
      data-state={done ? "done" : current ? "current" : "later"}
      aria-current={current ? "step" : undefined}
    >
      <h4>
        <span className="tick">{done && <CheckIcon />}</span>
        {title}
      </h4>
      {(current || (stay && done)) && <div>{children}</div>}
    </li>
  );
}

const Waiting = ({ children }: { children: string }) => (
  <p className="waiting" role="status">
    <span aria-hidden="true" />
    {children}
  </p>
);

function Allow() {
  const [system, setSystem] = useState<System>(currentSystem);
  const [copied, setCopied] = useState(false);
  const command = allowCommand(system, location.origin);
  const { restart } = SYSTEMS.find((entry) => entry.id === system) ?? {
    restart: "",
  };
  return (
    <>
      <fieldset className="systems">
        <legend className="sr">Your computer</legend>
        {SYSTEMS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            aria-pressed={entry.id === system}
            onClick={() => {
              setSystem(entry.id);
              setCopied(false);
            }}
          >
            {entry.name}
          </button>
        ))}
      </fieldset>
      <p>
        Run this in {system === "windows" ? "Command Prompt" : "a terminal"}:
      </p>
      <div className="command">
        <code>{command}</code>
        <button
          type="button"
          className="quiet-button"
          onClick={async () => {
            await navigator.clipboard.writeText(command);
            setCopied(true);
          }}
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      {restart && <p>{restart}</p>}
      <Waiting>Waiting for permission</Waiting>
    </>
  );
}

function Models({
  job,
  state,
  onPulled,
  onDone,
}: {
  job: Job;
  state: OllamaState | null;
  onPulled: () => Promise<void>;
  onDone: () => void;
}) {
  const choice = useChoice(job);
  const [pull, setPull] = useState<{ id: string; share: number } | null>(null);
  const [problem, setProblem] = useState("");
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => stop.current?.abort(), []);

  const installed = state?.kind === "ready" ? state.models : [];
  const has = new Set(installed.map((model) => model.id));
  const chosen = choice?.where === "local" ? choice.id : null;

  const get = async (id: string) => {
    const controller = new AbortController();
    stop.current = controller;
    setProblem("");
    setPull({ id, share: 0 });
    try {
      await pullModel(
        id,
        (share) =>
          // Ollama reports layer by layer; never let the bar run backwards.
          setPull((now) => ({ id, share: Math.max(now?.share ?? 0, share) })),
        controller.signal,
      );
      choose(job, { where: "local", id, name: id });
      await onPulled();
    } catch (error) {
      if (!controller.signal.aborted) setProblem(messageOf(error));
    } finally {
      setPull(null);
    }
  };

  return (
    <>
      <ul className="local-models">
        {installed.map((model) => (
          <li key={model.id}>
            <button
              type="button"
              aria-pressed={model.id === chosen}
              onClick={() =>
                choose(job, { where: "local", id: model.id, name: model.id })
              }
            >
              {model.id}
              <small>{gigabytes(model.size)}</small>
            </button>
          </li>
        ))}
        {SUGGESTED_LOCAL[job]
          .filter((model) => !has.has(model.id))
          .map((model) => (
            <li key={model.id} className="offer">
              <span>
                {model.id}
                <small>
                  {model.size}, needs {model.needs}
                </small>
              </span>
              {pull?.id === model.id ? (
                <>
                  <progress
                    value={pull.share}
                    aria-label={`Downloading ${model.id}`}
                  />
                  <span className="share">{Math.round(pull.share * 100)}%</span>
                  <button
                    type="button"
                    className="quiet-button"
                    onClick={() => stop.current?.abort()}
                  >
                    Stop
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="quiet-button"
                  disabled={pull !== null}
                  onClick={() => get(model.id)}
                >
                  Download
                </button>
              )}
            </li>
          ))}
      </ul>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <div className="row end">
        <button
          type="button"
          className="button"
          disabled={!chosen || !has.has(chosen)}
          onClick={onDone}
        >
          Done
        </button>
      </div>
    </>
  );
}
