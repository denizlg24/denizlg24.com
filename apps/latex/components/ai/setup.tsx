"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Dialog } from "@/components/dialog";
import { CheckIcon, OutIcon } from "@/components/icons";
import { choose, useChoice } from "@/lib/ai/choice";
import {
  type AiStatus,
  type CredentialProvider,
  type CredentialStatus,
  type ModelInfo,
  PROVIDERS,
  providerInfo,
  recognizeKey,
} from "@/lib/ai/providers";
import { call, getJson, messageOf } from "@/lib/api";
import { ago } from "@/lib/time";
import { LocalSetup } from "./local-setup";
import "./setup.css";

type Place = CredentialProvider | "local";

export function AssistantSetup({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onClose={onClose} title="Assistant">
      <Setup onDone={onClose} />
    </Dialog>
  );
}

function Setup({ onDone }: { onDone: () => void }) {
  const choice = useChoice();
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
  const shown: Place =
    place ??
    (choice?.where === "local"
      ? "local"
      : (status.credentials[0]?.provider ?? "gateway"));
  const state = (id: CredentialProvider) => {
    const row = saved.get(id);
    if (!row) return "";
    return row.refusal ? "Needs a new key" : `Key ending ${row.hint}`;
  };

  return (
    <div className="setup">
      <nav aria-label="Where the assistant runs">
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
          <LocalSetup onDone={onDone} />
        ) : (
          <KeyPanel
            key={shown}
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
  );
}

function KeyPanel({
  provider,
  status,
  saved,
  carried,
  onOther,
  onChange,
  onDone,
}: {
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
  const choice = useChoice();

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
      if (choice?.where === "hosted" && next && !usable(next, choice.id))
        choose(null);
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
  models,
  onDone,
}: {
  models: ModelInfo[];
  onDone: () => void;
}) {
  const choice = useChoice();
  const [query, setQuery] = useState("");
  const found = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return models.filter((model) => {
      const text =
        `${model.name} ${model.id} ${providerInfo(model.provider).name}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [models, query]);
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
                choose({ where: "hosted", id: model.id, name: model.name })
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
