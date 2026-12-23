"use client";

import { ConsoleSection } from "@repo/console/page";
import {
  type EvalRunInput,
  evalRunInputSchema,
  type ModelParams,
  type Scorer,
  scorerSchema,
} from "@repo/llm-core/contract";
import { Button } from "@repo/ui/button";
import { Checkbox } from "@repo/ui/checkbox";
import { X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { createRun } from "@/app/actions/evals";
import {
  draftParams,
  issueAt,
  PARAMS,
  paramIssue,
  paramsDraft,
  parseNumber,
} from "@/lib/drafts";
import { exact } from "@/lib/format";
import { newScorer, SCORER_LABEL } from "@/lib/scorers";
import { ChoiceInput, FieldRow, TextArea, TextInput } from "./form";
import { useMarkUsed } from "./fresh-form";
import { ParamsEditor } from "./params-editor";
import { useRun } from "./use-run";

export interface EvalChoices {
  datasets: { id: string; name: string; items: number; expected: number }[];
  models: { id: string; enabled: boolean; defaultParams: ModelParams }[];
  prompts: {
    id: string;
    name: string;
    productionVersion: number | null;
    versions: { version: number; note: string; params: ModelParams }[];
  }[];
}

const KINDS = scorerSchema.options.map((option) => option.shape.kind.value);
const isKind = (value: string): value is Scorer["kind"] =>
  KINDS.some((kind) => kind === value);

function ScorerRow({
  scorer,
  index,
  models,
  onChange,
  onRemove,
}: {
  scorer: Scorer;
  index: number;
  models: EvalChoices["models"];
  onChange: (scorer: Scorer) => void;
  onRemove: (() => void) | null;
}) {
  const [seconds, setSeconds] = useState(
    scorer.kind === "max_latency" ? String(scorer.ms / 1000) : "",
  );
  const issue = scorerSchema.safeParse(scorer).error;
  let regex: string | null = null;
  if (scorer.kind === "regex")
    try {
      new RegExp(scorer.pattern);
    } catch {
      regex = "Not a regular expression";
    }
  const label = `Scorer ${index + 1}`;
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 border-b border-border/60 py-2.5 sm:grid-cols-[12rem_minmax(0,1fr)_auto]">
      <ChoiceInput
        label={label}
        value={scorer.kind}
        options={KINDS.map((kind) => ({
          value: kind,
          label: SCORER_LABEL[kind],
        }))}
        onChange={(kind) => {
          if (!isKind(kind)) return;
          setSeconds("5");
          onChange(
            newScorer(kind, models.find((model) => model.enabled)?.id ?? ""),
          );
        }}
      />
      <div className="order-3 col-span-2 flex min-w-0 flex-col gap-2 sm:order-none sm:col-span-1">
        {scorer.kind === "exact" || scorer.kind === "contains" ? (
          <label className="flex h-8 items-center gap-2 text-[13px] text-muted-foreground">
            <Checkbox
              checked={scorer.ignoreCase}
              onCheckedChange={(checked) =>
                onChange({ ...scorer, ignoreCase: checked === true })
              }
            />
            Ignore case
          </label>
        ) : null}
        {scorer.kind === "regex" ? (
          <TextInput
            mono
            aria-label={`${label} pattern`}
            placeholder="^(yes|no)$"
            value={scorer.pattern}
            invalid={issue !== undefined || regex !== null}
            onChange={(event) =>
              onChange({ ...scorer, pattern: event.target.value })
            }
          />
        ) : null}
        {scorer.kind === "max_latency" ? (
          <span className="flex items-center gap-2 text-[13px] text-muted-foreground">
            <TextInput
              aria-label={`${label} seconds`}
              inputMode="decimal"
              className="w-24 tabular-nums"
              value={seconds}
              invalid={issue !== undefined}
              onChange={(event) => {
                setSeconds(event.target.value);
                onChange({
                  ...scorer,
                  ms: Math.round(
                    (parseNumber(event.target.value) ?? Number.NaN) * 1000,
                  ),
                });
              }}
            />
            seconds
          </span>
        ) : null}
        {scorer.kind === "judge" ? (
          <>
            <TextArea
              rows={1}
              className="min-h-8"
              aria-label={`${label} criteria`}
              placeholder="Criteria"
              value={scorer.criteria}
              onChange={(event) =>
                onChange({ ...scorer, criteria: event.target.value })
              }
            />
            <ChoiceInput
              label={`${label} model`}
              value={scorer.modelId}
              options={models.map((model) => ({
                value: model.id,
                label: model.id,
                disabled: !model.enabled,
                hint: model.enabled ? undefined : "disabled",
              }))}
              onChange={(modelId) => onChange({ ...scorer, modelId })}
            />
          </>
        ) : null}
        {regex ? (
          <p role="alert" className="text-xs text-status-critical">
            {regex}
          </p>
        ) : null}
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`Remove scorer ${index + 1}`}
        disabled={onRemove === null}
        onClick={() => onRemove?.()}
      >
        <X />
      </Button>
    </li>
  );
}

function regexWorks(scorer: Scorer): boolean {
  if (scorer.kind !== "regex") return true;
  try {
    new RegExp(scorer.pattern);
    return true;
  } catch {
    return false;
  }
}

export function EvalForm({
  start,
  choices,
}: {
  start: EvalRunInput;
  choices: EvalChoices;
}) {
  const id = useId();
  const router = useRouter();
  const { run, pending } = useRun();
  const markUsed = useMarkUsed();
  const [name, setName] = useState(start.name);
  const [datasetId, setDatasetId] = useState(start.datasetId);
  const [modelId, setModelId] = useState(start.modelId);
  const [promptId, setPromptId] = useState(start.promptId);
  const [promptVersion, setPromptVersion] = useState(start.promptVersion);
  const [params, setParams] = useState(() => paramsDraft(start.params));
  const [scorers, setScorers] = useState(
    start.scorers.map((scorer, index) => ({ key: index, scorer })),
  );
  const [touched, setTouched] = useState(false);

  const dataset = choices.datasets.find((entry) => entry.id === datasetId);
  const prompt = choices.prompts.find((entry) => entry.id === promptId);
  const version = prompt?.versions.find(
    (entry) => entry.version === promptVersion,
  );
  const model = choices.models.find((entry) => entry.id === modelId);
  const suggested = [
    prompt ? `${prompt.name} v${promptVersion}` : dataset?.name,
    modelId,
  ]
    .filter(Boolean)
    .join(" · ");
  const input: EvalRunInput = {
    name: name.trim() || suggested,
    datasetId,
    modelId,
    promptId,
    promptVersion,
    params: draftParams(params),
    scorers: scorers.map((entry) => entry.scorer),
  };
  const parsed = evalRunInputSchema.safeParse(input);
  const valid =
    parsed.success &&
    input.scorers.every(regexWorks) &&
    PARAMS.every(({ key }) => paramIssue(params, key) === null);
  const needsExpected =
    dataset !== undefined &&
    dataset.expected < dataset.items &&
    input.scorers.some((scorer) =>
      ["exact", "contains", "json_equals"].includes(scorer.kind),
    );
  return (
    <form
      className="flex max-w-3xl flex-col gap-8"
      onSubmit={async (event) => {
        event.preventDefault();
        setTouched(true);
        if (!parsed.success || !valid) return;
        const created = await run("create", () => createRun(parsed.data));
        if (!created) return;
        markUsed();
        router.push(`/evals/${created.id}`);
      }}
    >
      <div className="flex flex-col gap-4">
        <FieldRow
          label="Dataset"
          htmlFor={`${id}-dataset`}
          issue={touched ? issueAt(parsed.error, "datasetId") : null}
          note={
            needsExpected && dataset
              ? `${exact(dataset.items - dataset.expected)} items have no expected answer`
              : null
          }
        >
          <ChoiceInput
            id={`${id}-dataset`}
            value={datasetId}
            options={choices.datasets.map((entry) => ({
              value: entry.id,
              label: entry.name,
              hint: `${exact(entry.items)} items`,
              disabled: entry.items === 0,
            }))}
            onChange={setDatasetId}
          />
        </FieldRow>
        <FieldRow
          label="Prompt"
          htmlFor={`${id}-prompt`}
          issue={issueAt(parsed.error, "promptId")}
        >
          <div className="flex gap-2">
            <ChoiceInput
              id={`${id}-prompt`}
              clearable
              value={promptId ?? ""}
              placeholder="The items' own messages"
              options={choices.prompts.map((entry) => ({
                value: entry.id,
                label: entry.name,
                hint: entry.productionVersion
                  ? `v${entry.productionVersion}`
                  : undefined,
              }))}
              onChange={(next) => {
                const chosen = choices.prompts.find(
                  (entry) => entry.id === next,
                );
                const first =
                  chosen?.versions.find(
                    (entry) => entry.version === chosen.productionVersion,
                  ) ?? chosen?.versions[0];
                setPromptId(chosen?.id ?? null);
                setPromptVersion(first?.version ?? null);
              }}
            />
            {prompt ? (
              <ChoiceInput
                label="Version"
                className="w-28 shrink-0"
                value={promptVersion === null ? "" : String(promptVersion)}
                options={prompt.versions.map((entry) => ({
                  value: String(entry.version),
                  label: `v${entry.version}`,
                  hint:
                    entry.version === prompt.productionVersion
                      ? "prod"
                      : entry.note.slice(0, 24),
                }))}
                onChange={(next) => setPromptVersion(Number(next))}
              />
            ) : null}
          </div>
        </FieldRow>
        <FieldRow
          label="Model"
          htmlFor={`${id}-model`}
          issue={touched ? issueAt(parsed.error, "modelId") : null}
        >
          <ChoiceInput
            id={`${id}-model`}
            value={modelId}
            options={choices.models.map((entry) => ({
              value: entry.id,
              label: entry.id,
              hint: entry.enabled ? undefined : "disabled",
              disabled: !entry.enabled,
            }))}
            onChange={setModelId}
          />
        </FieldRow>
        <FieldRow
          label="Name"
          htmlFor={`${id}-name`}
          issue={issueAt(parsed.error, "name")}
        >
          <TextInput
            id={`${id}-name`}
            value={name}
            placeholder={suggested}
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
          />
        </FieldRow>
      </div>
      <ConsoleSection label="Scorers" count={scorers.length}>
        <div className="flex flex-col gap-2">
          <ul className="-mt-1 flex flex-col">
            {scorers.map(({ key, scorer }, index) => (
              <ScorerRow
                key={key}
                scorer={scorer}
                index={index}
                models={choices.models}
                onChange={(next) =>
                  setScorers(
                    scorers.map((entry) =>
                      entry.key === key ? { key, scorer: next } : entry,
                    ),
                  )
                }
                onRemove={
                  scorers.length === 1
                    ? null
                    : () =>
                        setScorers(scorers.filter((entry) => entry.key !== key))
                }
              />
            ))}
          </ul>
          <ChoiceInput
            label="Add a scorer"
            className="w-48"
            value=""
            disabled={scorers.length >= 10}
            placeholder="Add a scorer"
            options={KINDS.map((kind) => ({
              value: kind,
              label: SCORER_LABEL[kind],
            }))}
            onChange={(kind) => {
              if (isKind(kind))
                setScorers([
                  ...scorers,
                  {
                    key: Math.max(...scorers.map((entry) => entry.key)) + 1,
                    scorer: newScorer(
                      kind,
                      choices.models.find((entry) => entry.enabled)?.id ?? "",
                    ),
                  },
                ]);
            }}
          />
        </div>
      </ConsoleSection>
      <ConsoleSection label="Params">
        <div className="pt-1">
          <ParamsEditor
            value={params}
            onChange={setParams}
            inherited={paramsDraft({
              ...model?.defaultParams,
              ...version?.params,
            })}
          />
        </div>
      </ConsoleSection>
      <div className="flex gap-2">
        <Button type="submit" disabled={!valid || pending !== null}>
          {dataset ? `Run ${exact(dataset.items)} items` : "Run"}
        </Button>
        <Button asChild variant="ghost">
          <Link href="/evals">Cancel</Link>
        </Button>
      </div>
    </form>
  );
}
