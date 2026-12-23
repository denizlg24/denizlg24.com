"use client";

import { ConsoleSection } from "@repo/console/page";
import { type ModelInput, modelInputSchema } from "@repo/llm-core/contract";
import { Button } from "@repo/ui/button";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { createModel, updateModel } from "@/app/actions/models";
import { stableJson } from "@/lib/diff";
import {
  draftParams,
  issueAt,
  numberText,
  paramsDraft,
  parseNumber,
} from "@/lib/drafts";
import { DiffView } from "./diff-view";
import { FieldRow, NameInput, TextArea, TextInput } from "./form";
import { useMarkUsed } from "./fresh-form";
import { ParamsEditor } from "./params-editor";
import { useRun } from "./use-run";

type NumberField =
  | "contextWindow"
  | "maxOutputTokens"
  | "concurrency"
  | "maxQueue"
  | "queueTimeoutMs"
  | "inputPrice"
  | "cachedInputPrice"
  | "outputPrice";
type TextField = "id" | "description" | "upstreamUrl" | "upstreamModel";

const GROUPS: { label: string; fields: [NumberField, string, string?][] }[] = [
  {
    label: "Capacity",
    fields: [
      ["contextWindow", "Context window"],
      ["maxOutputTokens", "Max output tokens", "Context"],
      ["concurrency", "Slots"],
      ["maxQueue", "Queue length"],
      ["queueTimeoutMs", "Queue timeout, s"],
    ],
  },
  {
    label: "Hosted price, USD per million",
    fields: [
      ["inputPrice", "Input"],
      ["cachedInputPrice", "Cached input"],
      ["outputPrice", "Output"],
    ],
  },
];

function draftOf(model: ModelInput) {
  return {
    text: {
      id: model.id,
      description: model.description,
      upstreamUrl: model.upstreamUrl,
      upstreamModel: model.upstreamModel,
    },
    keyEnv: model.upstreamKeyEnv ?? "",
    aliases: model.aliases,
    numbers: {
      contextWindow: numberText(model.contextWindow),
      maxOutputTokens: numberText(model.maxOutputTokens),
      concurrency: numberText(model.concurrency),
      maxQueue: numberText(model.maxQueue),
      queueTimeoutMs: numberText(model.queueTimeoutMs / 1000),
      inputPrice: numberText(model.inputPrice),
      cachedInputPrice: numberText(model.cachedInputPrice),
      outputPrice: numberText(model.outputPrice),
    },
    params: paramsDraft(model.defaultParams),
  };
}

/** The whole configuration; on an existing model a save shows its diff first. */
export function ModelForm({
  model,
  revision,
  taken,
  keyEnvs,
}: {
  model: ModelInput;
  /** The one on screen; null while creating. */
  revision: number | null;
  /** Ids and aliases other models answer to. */
  taken: string[];
  keyEnvs: string[];
}) {
  const id = useId();
  const create = revision === null;
  const router = useRouter();
  const { run, pending } = useRun();
  const markUsed = useMarkUsed();
  const [draft, setDraft] = useState(() => draftOf(model));
  const [note, setNote] = useState("");
  const [touched, setTouched] = useState(false);

  const number = (field: NumberField) =>
    parseNumber(draft.numbers[field]) ?? Number.NaN;
  const input: ModelInput = {
    ...draft.text,
    aliases: draft.aliases,
    enabled: model.enabled,
    upstreamKeyEnv: draft.keyEnv || null,
    contextWindow: number("contextWindow"),
    maxOutputTokens: parseNumber(draft.numbers.maxOutputTokens),
    concurrency: number("concurrency"),
    maxQueue: number("maxQueue"),
    queueTimeoutMs: number("queueTimeoutMs") * 1000,
    inputPrice: number("inputPrice"),
    cachedInputPrice: number("cachedInputPrice"),
    outputPrice: number("outputPrice"),
    defaultParams: draftParams(draft.params),
  };
  const parsed = modelInputSchema.safeParse(input);
  const clash = [draft.text.id, ...draft.aliases].find((name) =>
    taken.includes(name),
  );
  const issue = (path: string) => issueAt(parsed.error, path);
  const before = stableJson(model);
  const after = stableJson(input);
  const changed = create || before !== after;

  const text = (
    field: TextField,
    label: string,
    extra: { placeholder?: string; mono?: boolean } = {},
  ) => {
    const wrong =
      field === "id" && clash === draft.text.id && clash !== ""
        ? "Taken"
        : issue(field);
    const show = touched || draft.text[field] !== "" ? wrong : null;
    return (
      <FieldRow label={label} htmlFor={`${id}-${field}`} issue={show}>
        <TextInput
          id={`${id}-${field}`}
          value={draft.text[field]}
          invalid={show !== null}
          autoFocus={create && field === "id"}
          onChange={(event) =>
            setDraft({
              ...draft,
              text: { ...draft.text, [field]: event.target.value },
            })
          }
          {...extra}
        />
      </FieldRow>
    );
  };

  return (
    <form
      className="flex max-w-3xl flex-col gap-8"
      onSubmit={async (event) => {
        event.preventDefault();
        setTouched(true);
        if (!parsed.success || clash) return;
        const values = parsed.data;
        if (create) {
          const result = await run("save", () => createModel(values, note));
          if (!result) return;
          markUsed();
          router.push(`/models/${encodeURIComponent(result.id)}`);
          return;
        }
        const result = await run("save", () =>
          updateModel(model.id, values, note, revision),
        );
        if (result) setNote("");
      }}
    >
      <div className="flex flex-col gap-4">
        {create ? text("id", "Name", { mono: true }) : null}
        <FieldRow
          label="Aliases"
          htmlFor={`${id}-aliases`}
          issue={
            clash && clash !== draft.text.id
              ? `${clash} is taken`
              : issue("aliases")
          }
        >
          <NameInput
            id={`${id}-aliases`}
            multiple
            value={draft.aliases}
            known={model.aliases}
            accept={(name) =>
              modelInputSchema.shape.aliases.safeParse([name]).success
            }
            onChange={(aliases) => setDraft({ ...draft, aliases })}
          />
        </FieldRow>
        <FieldRow
          label="Description"
          htmlFor={`${id}-description`}
          issue={issue("description")}
        >
          <TextArea
            id={`${id}-description`}
            className="min-h-8"
            value={draft.text.description}
            onChange={(event) =>
              setDraft({
                ...draft,
                text: { ...draft.text, description: event.target.value },
              })
            }
          />
        </FieldRow>
      </div>
      <ConsoleSection label="Upstream">
        <div className="flex flex-col gap-4 pt-1">
          {text("upstreamUrl", "URL", {
            mono: true,
            placeholder: "http://127.0.0.1:8080",
          })}
          {text("upstreamModel", "Model", { mono: true })}
          <FieldRow
            label="Key variable"
            htmlFor={`${id}-env`}
            issue={
              issue("upstreamKeyEnv") === null ? null : "Like NAME_API_KEY"
            }
          >
            <NameInput
              id={`${id}-env`}
              value={draft.keyEnv ? [draft.keyEnv] : []}
              known={["", ...keyEnvs].filter((name) => name !== "")}
              accept={(name) =>
                modelInputSchema.shape.upstreamKeyEnv.safeParse(name).success
              }
              onChange={([keyEnv]) =>
                setDraft({
                  ...draft,
                  keyEnv: keyEnv === draft.keyEnv ? "" : (keyEnv ?? ""),
                })
              }
            />
          </FieldRow>
        </div>
      </ConsoleSection>
      {GROUPS.map((group) => (
        <ConsoleSection key={group.label} label={group.label}>
          <div className="grid grid-cols-2 gap-x-6 gap-y-4 pt-1 sm:grid-cols-3">
            {group.fields.map(([field, label, placeholder]) => {
              const wrong = issue(field);
              return (
                <div key={field} className="flex flex-col gap-1">
                  <label
                    htmlFor={`${id}-${field}`}
                    className="text-xs text-muted-foreground"
                  >
                    {label}
                  </label>
                  <TextInput
                    id={`${id}-${field}`}
                    className="tabular-nums"
                    placeholder={placeholder}
                    value={draft.numbers[field]}
                    invalid={wrong !== null}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        numbers: {
                          ...draft.numbers,
                          [field]: event.target.value,
                        },
                      })
                    }
                  />
                  {wrong ? (
                    <p role="alert" className="text-xs text-status-critical">
                      {wrong}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        </ConsoleSection>
      ))}
      <ConsoleSection label="Default params">
        <div className="pt-1">
          <ParamsEditor
            value={draft.params}
            onChange={(params) => setDraft({ ...draft, params })}
          />
        </div>
      </ConsoleSection>
      {create || changed ? (
        <ConsoleSection label={create ? "Save" : "Changes"}>
          {create ? null : <DiffView before={before} after={after} />}
          <div className="flex flex-wrap items-center gap-2 pt-1">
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
                pending !== null ||
                clash !== undefined ||
                ((touched || !create) && !parsed.success)
              }
            >
              {create ? "Create model" : "Save"}
            </Button>
            {create ? (
              <Button asChild variant="ghost">
                <Link href="/models">Cancel</Link>
              </Button>
            ) : (
              <Button
                variant="ghost"
                onClick={() => {
                  setDraft(draftOf(model));
                  setNote("");
                }}
              >
                Reset
              </Button>
            )}
          </div>
        </ConsoleSection>
      ) : null}
    </form>
  );
}
