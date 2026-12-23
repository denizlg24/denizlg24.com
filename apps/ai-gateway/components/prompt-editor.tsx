"use client";

import { ConsoleSection } from "@repo/console/page";
import {
  type ChatMessage,
  type ModelParams,
  promptInputSchema,
} from "@repo/llm-core/contract";
import { Button } from "@repo/ui/button";
import { ArrowUpRight, Play, Square } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { createPrompt, savePromptVersion } from "@/app/actions/prompts";
import { promptText, stableJson } from "@/lib/diff";
import {
  draftParams,
  issueAt,
  PARAMS,
  paramIssue,
  paramsDraft,
} from "@/lib/drafts";
import { issueText } from "@/lib/messages";
import { fillVariables, variablesOf } from "@/lib/template";
import { ChatOutput } from "./chat-output";
import { DiffView } from "./diff-view";
import { ChoiceInput, FieldRow, TextInput } from "./form";
import { useMarkUsed } from "./fresh-form";
import { MessagesEditor } from "./messages-editor";
import { ParamsEditor } from "./params-editor";
import { useChat } from "./use-chat";
import { useRun } from "./use-run";
import { VariablesEditor } from "./variables-editor";

interface Draft {
  messages: ChatMessage[];
  params: ModelParams;
  modelId: string | null;
}

export interface EditorModel {
  id: string;
  enabled: boolean;
  defaultParams: ModelParams;
}

/** The prompt being written beside a run of it; saving never changes a version. */
export function PromptEditor({
  prompt,
  version,
  models,
  names = [],
}: {
  /** Null while creating. */
  prompt: { id: string; name: string; latest: number } | null;
  version: Draft & { version: number };
  models: EditorModel[];
  /** Taken names, while creating. */
  names?: string[];
}) {
  const id = useId();
  const router = useRouter();
  const { run, pending } = useRun();
  const markUsed = useMarkUsed();
  const chat = useChat();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [messages, setMessages] = useState(version.messages);
  const [params, setParams] = useState(() => paramsDraft(version.params));
  const [modelId, setModelId] = useState(version.modelId ?? "");
  const [note, setNote] = useState("");
  const [variables, setVariables] = useState<Record<string, string>>({});

  const draft: Draft = {
    messages,
    params: draftParams(params),
    modelId: modelId || null,
  };
  const wanted = variablesOf(messages);
  const valid =
    issueText(messages) === null &&
    PARAMS.every(({ key }) => paramIssue(params, key) === null);
  const changed =
    stableJson(draft) !==
    stableJson({
      messages: version.messages,
      params: version.params,
      modelId: version.modelId,
    });
  const nameIssue = names.includes(name)
    ? "Already a prompt"
    : issueAt(
        promptInputSchema.pick({ name: true }).safeParse({ name }).error,
        "name",
      );
  const running = chat.state.status === "running";
  const target = modelId || models.find((model) => model.enabled)?.id || "";

  const attempt = () => {
    const values = Object.fromEntries(
      wanted.map((variable) => [variable, variables[variable] ?? ""]),
    );
    const byName = prompt !== null && !changed;
    void chat.start({
      model: target,
      params: draft.params,
      messages: byName ? [] : fillVariables(messages, values),
      prompt: byName
        ? { name: prompt.name, version: version.version, variables: values }
        : null,
    });
  };

  const save = async () => {
    const input = { ...draft, note };
    if (prompt) {
      const result = await run(
        "save",
        () => savePromptVersion(prompt.id, input, prompt.latest),
        "Saved",
      );
      if (result) {
        setNote("");
        router.replace(`/prompts/${prompt.id}`, { scroll: false });
      }
      return;
    }
    const result = await run("save", () =>
      createPrompt({ ...input, name, description }),
    );
    if (!result) return;
    markUsed();
    router.push(`/prompts/${result.id}`);
  };

  return (
    <div className="grid gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="flex min-w-0 flex-col gap-6">
        {prompt ? null : (
          <div className="flex flex-col gap-4">
            <FieldRow
              label="Name"
              htmlFor={`${id}-name`}
              issue={name ? nameIssue : null}
            >
              <TextInput
                id={`${id}-name`}
                autoFocus
                mono
                value={name}
                invalid={name !== "" && nameIssue !== null}
                onChange={(event) => setName(event.target.value)}
              />
            </FieldRow>
            <FieldRow label="Description" htmlFor={`${id}-description`}>
              <TextInput
                id={`${id}-description`}
                maxLength={500}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </FieldRow>
          </div>
        )}
        <MessagesEditor value={messages} onChange={setMessages} minRows={4} />
        {prompt && changed ? (
          <ConsoleSection label="Changes">
            <DiffView before={promptText(version)} after={promptText(draft)} />
          </ConsoleSection>
        ) : null}
        {!prompt || changed ? (
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <TextInput
              aria-label="Note"
              placeholder="Note"
              maxLength={500}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              className="min-w-40 flex-1"
            />
            <Button
              type="submit"
              disabled={
                !valid ||
                pending !== null ||
                (prompt === null && nameIssue !== null)
              }
            >
              {prompt ? "Save version" : "Create prompt"}
            </Button>
            {prompt ? (
              <Button
                variant="ghost"
                onClick={() => {
                  setMessages(version.messages);
                  setParams(paramsDraft(version.params));
                  setModelId(version.modelId ?? "");
                }}
              >
                Reset
              </Button>
            ) : (
              <Button asChild variant="ghost">
                <Link href="/prompts">Cancel</Link>
              </Button>
            )}
          </form>
        ) : null}
        <ChatOutput state={chat.state} />
      </div>
      <div className="flex min-w-0 flex-col gap-6">
        <ConsoleSection label="Model">
          <ChoiceInput
            label="Model"
            clearable
            value={modelId}
            placeholder="Caller's choice"
            options={models.map((model) => ({
              value: model.id,
              label: model.id,
              hint: model.enabled ? undefined : "disabled",
            }))}
            onChange={setModelId}
          />
        </ConsoleSection>
        <ConsoleSection label="Params">
          <ParamsEditor
            dense
            value={params}
            onChange={setParams}
            inherited={(() => {
              const model = models.find((entry) => entry.id === modelId);
              return model ? paramsDraft(model.defaultParams) : undefined;
            })()}
          />
        </ConsoleSection>
        <ConsoleSection
          label="Try"
          actions={
            <>
              {prompt ? (
                <Button asChild variant="ghost" size="sm">
                  <Link
                    href={`/playground?prompt=${prompt.id}&version=${version.version}`}
                  >
                    Playground
                    <ArrowUpRight />
                  </Link>
                </Button>
              ) : null}
              {running ? (
                <Button size="sm" variant="outline" onClick={chat.stop}>
                  <Square />
                  Stop
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!valid || !target}
                  onClick={attempt}
                >
                  <Play />
                  Run
                </Button>
              )}
            </>
          }
        >
          {wanted.length > 0 ? (
            <VariablesEditor
              names={wanted}
              values={variables}
              onChange={setVariables}
            />
          ) : null}
        </ConsoleSection>
      </div>
    </div>
  );
}
