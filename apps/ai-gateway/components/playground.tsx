"use client";

import { ConsolePage, ConsoleTitle } from "@repo/console/page";
import type { ChatMessage, ModelParams } from "@repo/llm-core/contract";
import { messagesSchema } from "@repo/llm-core/contract";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { ChevronRight, Columns2, Play, Square, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useEffectEvent, useState } from "react";
import { createPrompt, savePromptVersion } from "@/app/actions/prompts";
import {
  draftParams,
  PARAMS,
  type ParamsDraft,
  paramIssue,
  paramsDraft,
  paramsSummary,
} from "@/lib/drafts";
import { issueText } from "@/lib/messages";
import type {
  PlaygroundInput,
  PlaygroundStart,
  PromptChoice,
} from "@/lib/playground";
import { fillVariables, variablesOf } from "@/lib/template";
import { ChatOutput } from "./chat-output";
import { ChoiceInput, NameInput } from "./form";
import { MessagesEditor } from "./messages-editor";
import { ParamsEditor } from "./params-editor";
import { useChat } from "./use-chat";
import { useRun } from "./use-run";
import { VariablesEditor } from "./variables-editor";

export interface PlaygroundModel {
  id: string;
  enabled: boolean;
  defaultParams: ModelParams;
}

interface Column {
  model: string;
  params: ParamsDraft;
  messages: ChatMessage[];
  /** The saved version these messages are, until they are edited. */
  prompt: { id: string; version: number } | null;
}

const EMPTY: ChatMessage[] = [{ role: "user", content: "" }];

function sameMessages(
  a: readonly ChatMessage[],
  b: readonly ChatMessage[],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (message, index) =>
        message.role === b[index]?.role && message.content === b[index].content,
    )
  );
}

function SavePrompt({
  column,
  prompts,
}: {
  column: Column;
  prompts: PromptChoice[];
}) {
  const { run, pending } = useRun();
  const [name, setName] = useState(
    prompts.find((prompt) => prompt.id === column.prompt?.id)?.name ?? "",
  );
  const [last, setLast] = useState<{ id: string; column: Column } | null>(null);
  // An edit after saving is unsaved again.
  const saved = last?.column === column ? last.id : null;
  const valid =
    issueText(column.messages) === null &&
    PARAMS.every(({ key }) => paramIssue(column.params, key) === null);
  const existing = prompts.find((prompt) => prompt.name === name);
  return (
    <div className="flex gap-2">
      <NameInput
        label="Prompt"
        value={name ? [name] : []}
        known={prompts.map((prompt) => prompt.name)}
        placeholder="Save as prompt"
        accept={(typed) => /^[a-z0-9][a-z0-9._-]{0,63}$/.test(typed)}
        onChange={([next]) => {
          setName(next ?? "");
          setLast(null);
        }}
      />
      {saved ? (
        <Button asChild variant="outline">
          <Link href={`/prompts/${saved}`}>Open</Link>
        </Button>
      ) : (
        <Button
          variant="outline"
          disabled={!name || !valid || pending !== null}
          onClick={async () => {
            const version = {
              messages: column.messages,
              params: draftParams(column.params),
              modelId: column.model || null,
              note: "From the playground",
            };
            if (existing) {
              const result = await run("save", () =>
                savePromptVersion(existing.id, version, existing.latestVersion),
              );
              if (result) setLast({ id: existing.id, column });
              return;
            }
            const result = await run("save", () =>
              createPrompt({ ...version, name, description: "" }),
            );
            if (result) setLast({ id: result.id, column });
          }}
        >
          {existing ? "Save version" : "Save"}
        </Button>
      )}
    </div>
  );
}

function Setup({
  column,
  models,
  prompts,
  onChange,
  open,
}: {
  column: Column;
  models: PlaygroundModel[];
  prompts: PromptChoice[];
  onChange: (change: Partial<Column>) => void;
  /** Parameters shown without asking. */
  open: boolean;
}) {
  const [shown, setShown] = useState(open);
  const model = models.find((entry) => entry.id === column.model);
  const prompt = prompts.find((entry) => entry.id === column.prompt?.id);
  const load = (id: string, version?: number) => {
    const next = prompts.find((entry) => entry.id === id);
    const chosen =
      next?.versions.find(
        (entry) =>
          entry.version ===
          (version ?? next.productionVersion ?? next.versions[0]?.version),
      ) ?? next?.versions[0];
    if (!next || !chosen) return;
    onChange({
      prompt: { id: next.id, version: chosen.version },
      messages: chosen.messages,
      params: paramsDraft(chosen.params),
      ...(chosen.modelId ? { model: chosen.modelId } : {}),
    });
  };
  return (
    <div className="flex flex-col gap-3">
      <ChoiceInput
        label="Model"
        value={column.model}
        onChange={(id) => onChange({ model: id })}
        options={models.map((entry) => ({
          value: entry.id,
          label: entry.id,
          hint: entry.enabled ? undefined : "disabled",
          disabled: !entry.enabled,
        }))}
      />
      <div className="flex gap-2">
        <ChoiceInput
          label="Prompt"
          value={column.prompt?.id ?? ""}
          placeholder={prompts.length === 0 ? "No prompts" : "Load a prompt"}
          clearable
          onChange={(id) => {
            if (id) load(id);
            else onChange({ prompt: null });
          }}
          options={prompts.map((entry) => ({
            value: entry.id,
            label: entry.name,
            hint: entry.productionVersion
              ? `v${entry.productionVersion}`
              : undefined,
          }))}
        />
        {prompt && column.prompt ? (
          <ChoiceInput
            label="Version"
            className="w-24 shrink-0"
            value={String(column.prompt.version)}
            onChange={(version) => load(prompt.id, Number(version))}
            options={prompt.versions.map((entry) => ({
              value: String(entry.version),
              label: `v${entry.version}`,
              hint:
                entry.version === prompt.productionVersion
                  ? "prod"
                  : entry.note.slice(0, 24),
            }))}
          />
        ) : null}
      </div>
      {open ? null : (
        <button
          type="button"
          aria-expanded={shown}
          onClick={() => setShown(!shown)}
          className="flex min-w-0 items-center gap-1.5 text-left text-xs text-muted-foreground hover:text-accent-strong"
        >
          <ChevronRight
            className={cn(
              "size-3 shrink-0 transition-transform",
              shown && "rotate-90",
            )}
          />
          <span className="shrink-0">Params</span>
          {shown ? null : (
            <span className="truncate">
              {paramsSummary(draftParams(column.params))}
            </span>
          )}
        </button>
      )}
      {shown ? (
        <ParamsEditor
          dense
          value={column.params}
          inherited={model ? paramsDraft(model.defaultParams) : undefined}
          onChange={(params) => onChange({ params })}
        />
      ) : null}
    </div>
  );
}

export function Playground({
  start,
  models,
  prompts,
}: {
  start: PlaygroundStart;
  models: PlaygroundModel[];
  prompts: PromptChoice[];
}) {
  const [first, setFirst] = useState<Column>(() => ({
    ...start,
    messages: start.messages.length > 0 ? start.messages : EMPTY,
    params: paramsDraft(start.params),
  }));
  const [second, setSecond] = useState<Column | null>(null);
  const [shared, setShared] = useState(true);
  const [variables, setVariables] = useState<Record<string, string>>({});
  const left = useChat();
  const right = useChat();

  const together = second !== null && shared;
  const columns = second ? [first, second] : [first];
  const messagesOf = (column: Column) =>
    together ? first.messages : column.messages;
  const names = [
    ...new Set(columns.flatMap((column) => variablesOf(messagesOf(column)))),
  ];
  const running =
    left.state.status === "running" || right.state.status === "running";
  const ready = columns.every(
    (column) =>
      column.model !== "" &&
      issueText(messagesOf(column)) === null &&
      PARAMS.every(({ key }) => paramIssue(column.params, key) === null),
  );

  const inputOf = (column: Column): PlaygroundInput | null => {
    const messages = messagesOf(column);
    const prompt = prompts.find((entry) => entry.id === column.prompt?.id);
    const saved = prompt?.versions.find(
      (entry) => entry.version === column.prompt?.version,
    );
    const untouched = saved && sameMessages(saved.messages, messages);
    // A turn left empty while composing is not a turn.
    const filled = messagesSchema.safeParse(
      fillVariables(messages, variables).filter(
        (message) => message.content.trim() !== "",
      ),
    );
    if (!filled.success) return null;
    return {
      model: column.model,
      params: draftParams(column.params),
      messages: untouched ? [] : filled.data,
      prompt:
        untouched && prompt
          ? {
              name: prompt.name,
              version: saved.version,
              variables: Object.fromEntries(
                names.map((name) => [name, variables[name] ?? ""]),
              ),
            }
          : null,
    };
  };

  const run = () => {
    if (!ready) return;
    const one = inputOf(first);
    if (one) void left.start(one);
    const two = second ? inputOf(second) : null;
    if (two) void right.start(two);
  };
  const stop = () => {
    left.stop();
    right.stop();
  };
  const onRunKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      run();
    } else if (
      event.key === "Escape" &&
      running &&
      !document.querySelector("[role=dialog],[role=listbox]")
    )
      stop();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onRunKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const change = (which: 0 | 1, next: Partial<Column>) => {
    if (which === 0) setFirst((current) => ({ ...current, ...next }));
    else setSecond((current) => (current ? { ...current, ...next } : current));
    // A second prompt brings its own messages, so they stop being shared.
    if (which === 1 && next.messages) setShared(false);
  };
  const continueFrom = (which: 0 | 1, text: string) => {
    const base = messagesOf(which === 0 || !second ? first : second);
    const messages: ChatMessage[] = [
      ...base,
      { role: "assistant", content: text },
      { role: "user", content: "" },
    ];
    if (together) setFirst((current) => ({ ...current, messages }));
    else change(which, { messages });
    (which === 0 ? left : right).clear();
  };

  const editor = (which: 0 | 1, column: Column) => (
    <MessagesEditor
      value={column.messages}
      minRows={2}
      onChange={(messages) =>
        which === 0
          ? setFirst((current) => ({ ...current, messages }))
          : setSecond((current) =>
              current ? { ...current, messages } : current,
            )
      }
    />
  );
  const variableEditor =
    names.length > 0 ? (
      <VariablesEditor
        names={names}
        values={variables}
        onChange={setVariables}
      />
    ) : null;

  return (
    <ConsolePage width="wide" className="gap-6">
      <ConsoleTitle
        title="Playground"
        actions={
          <>
            {second ? (
              <Button
                variant="ghost"
                size="sm"
                aria-pressed={shared}
                onClick={() => {
                  if (shared)
                    setSecond({ ...second, messages: first.messages });
                  setShared(!shared);
                }}
              >
                {shared ? "Shared messages" : "Separate messages"}
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={second ? "Close the second column" : "Compare"}
              title={second ? "Close the second column" : "Compare"}
              onClick={() => {
                if (second) {
                  right.clear();
                  setSecond(null);
                  setShared(true);
                } else setSecond(first);
              }}
            >
              {second ? <X /> : <Columns2 />}
            </Button>
            {running ? (
              <Button size="sm" variant="outline" onClick={stop}>
                <Square />
                Stop
              </Button>
            ) : (
              <Button size="sm" disabled={!ready} title="⌘ Enter" onClick={run}>
                <Play />
                Run
              </Button>
            )}
          </>
        }
      />
      {second ? (
        <>
          {together ? (
            <div className="flex flex-col gap-5">{editor(0, first)}</div>
          ) : null}
          {variableEditor}
          <div className="grid gap-x-10 gap-y-10 md:grid-cols-2">
            {([0, 1] as const).map((which) => {
              const column = which === 0 ? first : second;
              const chat = which === 0 ? left : right;
              return (
                <div key={which} className="flex min-w-0 flex-col gap-5">
                  <Setup
                    column={column}
                    models={models}
                    prompts={prompts}
                    open={false}
                    onChange={(next) => change(which, next)}
                  />
                  {together ? null : editor(which, column)}
                  <ChatOutput
                    state={chat.state}
                    onContinue={() => continueFrom(which, chat.state.text)}
                  />
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <div className="grid gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="flex min-w-0 flex-col gap-6">
            {editor(0, first)}
            <ChatOutput
              state={left.state}
              onContinue={() => continueFrom(0, left.state.text)}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-6 max-lg:row-start-1">
            <Setup
              column={first}
              models={models}
              prompts={prompts}
              open
              onChange={(next) => change(0, next)}
            />
            {variableEditor}
            <SavePrompt
              key={first.prompt?.id ?? ""}
              column={first}
              prompts={prompts}
            />
          </div>
        </div>
      )}
    </ConsolePage>
  );
}
