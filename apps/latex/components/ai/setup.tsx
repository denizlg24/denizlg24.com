"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Dialog } from "@/components/dialog";
import { CheckIcon, OutIcon } from "@/components/icons";
import {
  choose,
  type Job,
  pauseCompletions,
  useChoice,
  useCompletionsPaused,
} from "@/lib/ai/choice";
import {
  type AiStatus,
  CREDITS,
  type CredentialProvider,
  type CredentialStatus,
  type CreditsStatus,
  type ModelInfo,
  PROVIDERS,
  providerInfo,
  recognizeKey,
} from "@/lib/ai/providers";
import { call, getJson, messageOf } from "@/lib/api";
import { creditCount } from "@/lib/billing/words";
import { ago } from "@/lib/time";
import { LocalSetup } from "./local-setup";
import "./setup.css";

type Place = CredentialProvider | "credits" | "local";

const JOBS: { id: Job; name: string }[] = [
  { id: "assistant", name: "Assistant" },
  { id: "completions", name: "Completions" },
];

export function AssistantSetup({
  open,
  job = "assistant",
  onClose,
}: {
  open: boolean;
  /** Which of the two to begin with. */
  job?: Job;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onClose={onClose} title="Writing help">
      <Setup start={job} onDone={onClose} />
    </Dialog>
  );
}

function Setup({ start, onDone }: { start: Job; onDone: () => void }) {
  const [job, setJob] = useState(start);
  const choices = {
    assistant: useChoice("assistant"),
    completions: useChoice("completions"),
  };
  const choice = choices[job];
  const paused = useCompletionsPaused();
  const off = job === "completions" && paused;
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [problem, setProblem] = useState("");
  const [place, setPlace] = useState<Place | null>(null);
  const [carried, setCarried] = useState("");

  const load = useCallback(async () => {
    try {
      const next = await getJson<AiStatus>("/api/ai");
      setStatus(next);
      setProblem("");
      return next;
    } catch (error) {
      setProblem(messageOf(error));
      return null;
    }
  }, []);
  useEffect(() => {
    void load();
    // Credits are bought in another tab.
    const back = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [load]);

  if (!status)
    return problem ? (
      <p className="problem" role="alert">
        {problem}{" "}
        <button type="button" className="quiet-button" onClick={load}>
          Try again
        </button>
      </p>
    ) : (
      <p className="note setup-wait">Loading…</p>
    );

  const saved = new Map(status.credentials.map((row) => [row.provider, row]));
  const begin = (): Place => {
    if (choice?.where === "local") return "local";
    if (choice?.where === "credits" && status.credits) return "credits";
    const own = status.credentials[0]?.provider;
    return own ?? (status.credits ? "credits" : "gateway");
  };
  const shown = place ?? begin();
  const state = (id: CredentialProvider) => {
    const row = saved.get(id);
    if (!row) return "";
    return row.refusal ? "Needs a new key" : `Key ending ${row.hint}`;
  };

  return (
    <>
      <div className="jobs">
        <div role="tablist" aria-label="What to set up">
          {JOBS.map(({ id, name }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={job === id}
              onClick={() => {
                setJob(id);
                setPlace(null);
                setCarried("");
              }}
            >
              {name}
              <small>
                {(id === "completions" && paused ? null : choices[id]?.name) ??
                  "Off"}
              </small>
            </button>
          ))}
        </div>
        <p>
          {job === "assistant"
            ? "Reads the project when you ask it something, and offers edits."
            : "Offers the next words when you pause. Tab takes them."}
        </p>
        {choice && (
          <button
            type="button"
            className="quiet-button"
            onClick={() =>
              job === "completions"
                ? pauseCompletions(!paused)
                : choose(job, null)
            }
          >
            {off ? "Turn on" : "Turn off"}
          </button>
        )}
      </div>
      <div className="setup">
        <nav aria-label="Where it runs">
          {status.credits && (
            <>
              <h3>Ready to use</h3>
              <button
                type="button"
                aria-current={shown === "credits"}
                onClick={() => setPlace("credits")}
              >
                Credits
                <small>{creditCount(status.credits.balance)}</small>
              </button>
            </>
          )}
          <h3>Your API key</h3>
          {PROVIDERS.map((provider) => (
            <button
              key={provider.id}
              type="button"
              aria-current={shown === provider.id}
              onClick={() => {
                setPlace(provider.id);
                setCarried("");
              }}
            >
              {provider.name}
              {state(provider.id) && <small>{state(provider.id)}</small>}
            </button>
          ))}
          <h3>Your computer</h3>
          <button
            type="button"
            aria-current={shown === "local"}
            onClick={() => setPlace("local")}
          >
            Ollama
            {choice?.where === "local" && <small>{choice.name}</small>}
          </button>
        </nav>
        <div className="setup-panel">
          {shown === "local" ? (
            <LocalSetup key={job} job={job} onDone={onDone} />
          ) : shown === "credits" ? (
            status.credits && (
              <CreditsPanel
                job={job}
                credits={status.credits}
                onDone={onDone}
              />
            )
          ) : (
            <KeyPanel
              key={`${job}-${shown}`}
              job={job}
              provider={shown}
              status={status}
              saved={saved.get(shown) ?? null}
              carried={carried}
              onOther={(provider, key) => {
                setCarried(key);
                setPlace(provider);
              }}
              onChange={load}
              onDone={onDone}
            />
          )}
        </div>
      </div>
    </>
  );
}

function CreditsPanel({
  job,
  credits,
  onDone,
}: {
  job: Job;
  credits: CreditsStatus;
  onDone: () => void;
}) {
  const choice = useChoice(job);
  const paused = useCompletionsPaused();
  const off = job === "completions" && paused;
  const name = credits[job];
  const has = credits.balance > 0;
  return (
    <>
      <h3>{name}</h3>
      <p>
        Nothing to set up. You buy credits once, and each answer uses what it
        costs. They do not expire.
      </p>
      <p>
        <strong>{creditCount(credits.balance)}</strong> left
      </p>
      <div className="row">
        {has &&
          (choice?.where === "credits" && !off ? (
            <button type="button" className="button" onClick={onDone}>
              Done
            </button>
          ) : (
            <button
              type="button"
              className="button"
              onClick={() =>
                choose(job, { where: "credits", id: CREDITS, name })
              }
            >
              Use {name}
            </button>
          ))}
        <a
          className={has ? "quiet-button" : "button"}
          href="/credits"
          target="_blank"
          rel="noreferrer"
        >
          Buy credits <OutIcon />
        </a>
      </div>
    </>
  );
}

function KeyPanel({
  job,
  provider,
  status,
  saved,
  carried,
  onOther,
  onChange,
  onDone,
}: {
  job: Job;
  provider: CredentialProvider;
  status: AiStatus;
  saved: CredentialStatus | null;
  carried: string;
  onOther: (provider: CredentialProvider, key: string) => void;
  onChange: () => Promise<AiStatus | null>;
  onDone: () => void;
}) {
  const info = providerInfo(provider);
  const [key, setKey] = useState(carried);
  const [testing, setTesting] = useState(false);
  const [problem, setProblem] = useState("");
  const [note, setNote] = useState("");
  const [replacing, setReplacing] = useState(false);
  const choices = {
    assistant: useChoice("assistant"),
    completions: useChoice("completions"),
  };

  const gateway = status.credentials.find((row) => row.provider === "gateway");
  const needsGateway =
    provider !== "gateway" &&
    !status.direct &&
    (!gateway || gateway.refusal !== null);

  const test = useCallback(
    async (value: string) => {
      const trimmed = value.trim();
      if (!trimmed) return;
      setTesting(true);
      setProblem("");
      try {
        const saved = await getJson<{ note: string | null }>(
          `/api/ai/credentials/${provider}`,
          { method: "PUT", json: { key: trimmed } },
        );
        setNote(saved.note ?? "");
        setKey("");
        setReplacing(false);
        await onChange();
      } catch (error) {
        setProblem(messageOf(error));
      } finally {
        setTesting(false);
      }
    },
    [provider, onChange],
  );

  // A key recognised in another provider's field arrives here with its owner.
  const arrived = useRef(false);
  useEffect(() => {
    if (!carried || arrived.current) return;
    arrived.current = true;
    void test(carried);
  }, [carried, test]);

  const entered = (value: string, pasted: boolean) => {
    setKey(value);
    setProblem("");
    if (!pasted) return;
    const owner = recognizeKey(value.trim());
    if (owner && owner !== provider) onOther(owner, value.trim());
    else if (owner) void test(value);
  };

  const remove = async () => {
    try {
      await call(`/api/ai/credentials/${provider}`, { method: "DELETE" });
      const next = await onChange();
      for (const { id } of JOBS) {
        const held = choices[id];
        if (held?.where === "hosted" && next && !usable(next, held.id))
          choose(id, null);
      }
    } catch (error) {
      setProblem(messageOf(error));
    }
  };

  if (needsGateway)
    return (
      <>
        <h3>{info.name}</h3>
        <p>
          Requests reach {info.name} through your own Vercel AI Gateway account,
          so that key comes first. {info.name} still bills you directly, with no
          markup.
        </p>
        <button
          type="button"
          className="button"
          onClick={() => onOther("gateway", "")}
        >
          Set up AI Gateway
        </button>
      </>
    );

  if (saved && !saved.refusal && !replacing)
    return (
      <>
        <div className="connected">
          <CheckIcon />
          <div>
            <h3>{info.name}</h3>
            <p className="note">
              Key ending {saved.hint}, checked {ago(saved.checkedAt)}
            </p>
          </div>
          <button
            type="button"
            className="quiet-button"
            onClick={() => setReplacing(true)}
          >
            Replace
          </button>
          <button type="button" className="quiet-button" onClick={remove}>
            Remove
          </button>
        </div>
        {note && <p className="note">{note}</p>}
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        <ModelPicker
          job={job}
          models={status.models.filter(
            (model) => provider === "gateway" || model.provider === provider,
          )}
          onDone={onDone}
        />
      </>
    );

  return (
    <>
      <h3>{info.name}</h3>
      {provider === "gateway" && (
        <p>
          One key for models from every provider, billed to your Vercel account.
        </p>
      )}
      {saved?.refusal && (
        <p className="problem" role="alert">
          {saved.refusal}
        </p>
      )}
      <ol className="steps">
        <li>
          <a
            className="button"
            href={info.keysUrl}
            target="_blank"
            rel="noreferrer"
          >
            Open the key page <OutIcon />
          </a>
        </li>
        {info.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
        <li>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void test(key);
            }}
          >
            <label htmlFor="api-key">Paste it here</label>
            <div className="row">
              <input
                id="api-key"
                className="field key"
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder={info.shape}
                value={key}
                disabled={testing}
                aria-invalid={problem !== ""}
                aria-describedby="api-key-state"
                onChange={(event) => entered(event.target.value, false)}
                onPaste={(event) => {
                  event.preventDefault();
                  entered(event.clipboardData.getData("text").trim(), true);
                }}
              />
              <button
                type="submit"
                className="button"
                disabled={testing || !key.trim()}
              >
                {testing ? "Testing…" : "Test and save"}
              </button>
            </div>
            <p
              id="api-key-state"
              className={problem ? "problem" : "note"}
              role="status"
            >
              {problem ||
                (testing
                  ? `Asking ${info.name}…`
                  : "Stored encrypted. Only its last four characters are ever shown again.")}
            </p>
          </form>
        </li>
      </ol>
      {replacing && (
        <button
          type="button"
          className="quiet-button"
          onClick={() => setReplacing(false)}
        >
          Keep the current key
        </button>
      )}
    </>
  );
}

/** Whether the keys that are left can still pay for a model. */
function usable(status: AiStatus, id: string): boolean {
  const live = status.credentials.filter((row) => !row.refusal);
  if (live.some((row) => row.provider === "gateway")) return true;
  const model = status.models.find((entry) => entry.id === id);
  return (
    status.direct &&
    model !== undefined &&
    live.some((row) => row.provider === model.provider)
  );
}

const price = (value: number | null) =>
  value === null ? "–" : `$${value < 1 ? value.toFixed(2) : +value.toFixed(2)}`;

function ModelPicker({
  job,
  models,
  onDone,
}: {
  job: Job;
  models: ModelInfo[];
  onDone: () => void;
}) {
  const choice = useChoice(job);
  const [query, setQuery] = useState("");
  const found = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    // Completions are asked for all the time, so the cheap ones come first.
    const ordered =
      job === "completions"
        ? [...models].sort(
            (a, b) =>
              (a.input ?? Number.POSITIVE_INFINITY) -
              (b.input ?? Number.POSITIVE_INFINITY),
          )
        : models;
    return ordered.filter((model) => {
      const text =
        `${model.name} ${model.id} ${providerInfo(model.provider).name}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [job, models, query]);
  const chosen = choice?.where === "hosted" ? choice.id : null;

  if (!models.length)
    return (
      <p className="problem">
        The model list did not load. Close this and try again in a minute.
      </p>
    );
  return (
    <div className="models">
      <div className="models-head">
        <h3 id="models">Model</h3>
        <input
          type="search"
          className="field"
          placeholder={`Search ${models.length} models`}
          aria-label="Search models"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <p className="models-key">
        <span>US dollars per million tokens</span>
        <span>In</span>
        <span>Out</span>
      </p>
      <ul aria-labelledby="models">
        {found.map((model) => (
          <li key={model.id}>
            <button
              type="button"
              aria-pressed={model.id === chosen}
              onClick={() =>
                choose(job, {
                  where: "hosted",
                  id: model.id,
                  name: model.name,
                })
              }
            >
              <span>
                {model.name}
                <small>{providerInfo(model.provider).name}</small>
              </span>
              <span>{price(model.input)}</span>
              <span>{price(model.output)}</span>
            </button>
          </li>
        ))}
        {!found.length && <li className="note">No model by that name</li>}
      </ul>
      <div className="row end">
        <button
          type="button"
          className="button"
          disabled={!chosen}
          onClick={onDone}
        >
          Done
        </button>
      </div>
    </div>
  );
}
