"use client";

import { ConsoleSection } from "@repo/console/page";
import { ChoiceGroup } from "@repo/console/settings";
import {
  type ApiKeyInput,
  apiKeyInputSchema,
  type CaptureMode,
} from "@repo/llm-core/contract";
import { Button } from "@repo/ui/button";
import { DateTimePicker } from "@repo/ui/date-time-picker";
import Link from "next/link";
import { useId, useState } from "react";
import { createKey } from "@/app/actions/keys";
import { issueAt, numberText, parseNumber } from "@/lib/drafts";
import { LIMITS, type LimitKey } from "@/lib/key-model";
import {
  FieldRow,
  MultiChoiceInput,
  NameInput,
  TextArea,
  TextInput,
} from "./form";
import { useMarkUsed } from "./fresh-form";
import { fromLocalText } from "./local-time";
import { SecretOnce } from "./secret-once";
import { useRun } from "./use-run";

/** What a new key starts with: a person's tool, not a public service. */
const START: Record<LimitKey, number | null> = {
  requestsPerMinute: 60,
  tokensPerMinute: null,
  requestsPerDay: null,
  tokensPerDay: 5_000_000,
  tokensPerMonth: null,
  maxConcurrent: 2,
  maxInputTokens: null,
  maxOutputTokens: null,
};

type LimitDraft = Record<LimitKey, string>;
const text = (key: LimitKey) => numberText(START[key]);

export function KeyForm({
  models,
  tags,
  names,
  base,
}: {
  models: { id: string; enabled: boolean }[];
  tags: string[];
  names: string[];
  base: string;
}) {
  const id = useId();
  const [name, setName] = useState("");
  const [allowed, setAllowed] = useState<string[]>([]);
  const [own, setOwn] = useState<string[]>([]);
  const [capture, setCapture] = useState<CaptureMode>("full");
  const [priority, setPriority] = useState("50");
  const [expires, setExpires] = useState("");
  const [notes, setNotes] = useState("");
  const [limits, setLimits] = useState<LimitDraft>({
    requestsPerMinute: text("requestsPerMinute"),
    tokensPerMinute: text("tokensPerMinute"),
    requestsPerDay: text("requestsPerDay"),
    tokensPerDay: text("tokensPerDay"),
    tokensPerMonth: text("tokensPerMonth"),
    maxConcurrent: text("maxConcurrent"),
    maxInputTokens: text("maxInputTokens"),
    maxOutputTokens: text("maxOutputTokens"),
  });
  const [touched, setTouched] = useState(false);
  const [created, setCreated] = useState<{
    id: string;
    secret: string;
  } | null>(null);
  const { run, pending } = useRun();
  const markUsed = useMarkUsed();

  const input: ApiKeyInput = {
    name,
    models: allowed,
    capture,
    priority: parseNumber(priority) ?? Number.NaN,
    expiresAt: fromLocalText(expires),
    tags: own,
    notes,
    requestsPerMinute: parseNumber(limits.requestsPerMinute),
    tokensPerMinute: parseNumber(limits.tokensPerMinute),
    requestsPerDay: parseNumber(limits.requestsPerDay),
    tokensPerDay: parseNumber(limits.tokensPerDay),
    tokensPerMonth: parseNumber(limits.tokensPerMonth),
    maxConcurrent: parseNumber(limits.maxConcurrent),
    maxInputTokens: parseNumber(limits.maxInputTokens),
    maxOutputTokens: parseNumber(limits.maxOutputTokens),
  };
  const parsed = apiKeyInputSchema.safeParse(input);
  const issue = (path: string) => issueAt(parsed.error, path);
  const taken = names.includes(name.trim());

  if (created)
    return (
      <div className="flex max-w-3xl flex-col gap-8">
        <SecretOnce
          secret={created.secret}
          base={base}
          model={
            allowed[0] ??
            models.find((model) => model.enabled)?.id ??
            models[0]?.id ??
            "model"
          }
        />
        <div>
          <Button asChild variant="outline">
            <Link href={`/keys/${created.id}`}>Open {name.trim()}</Link>
          </Button>
        </div>
      </div>
    );

  return (
    <form
      className="flex max-w-3xl flex-col gap-8"
      onSubmit={async (event) => {
        event.preventDefault();
        setTouched(true);
        if (!parsed.success || taken) return;
        const result = await run("create", () => createKey(parsed.data));
        if (result) {
          markUsed();
          setCreated(result);
          window.scrollTo({ top: 0 });
        }
      }}
    >
      <div className="flex flex-col gap-4">
        <FieldRow
          label="Name"
          htmlFor={`${id}-name`}
          issue={
            taken
              ? "Already a key"
              : touched || name.length > 0
                ? issue("name")
                : null
          }
        >
          <TextInput
            id={`${id}-name`}
            autoFocus
            value={name}
            invalid={taken || (touched && issue("name") !== null)}
            onChange={(event) => setName(event.target.value)}
          />
        </FieldRow>
        <FieldRow
          label="Models"
          htmlFor={`${id}-models`}
          issue={issue("models")}
        >
          <MultiChoiceInput
            id={`${id}-models`}
            value={allowed}
            placeholder="All"
            options={models.map((model) => ({
              value: model.id,
              label: model.id,
              hint: model.enabled ? undefined : "disabled",
            }))}
            onChange={setAllowed}
          />
        </FieldRow>
        <FieldRow label="Tags" htmlFor={`${id}-tags`} issue={issue("tags")}>
          <NameInput
            id={`${id}-tags`}
            multiple
            value={own}
            known={tags}
            accept={(tag) => tag.length > 0 && tag.length <= 40}
            onChange={setOwn}
          />
        </FieldRow>
        <FieldRow label="Expires" issue={issue("expiresAt")}>
          <DateTimePicker
            value={expires}
            onValueChange={(value) => setExpires(value ?? "")}
            aria-label="Expires"
            placeholder="Never"
            clearable
            className="h-8 w-full"
          />
        </FieldRow>
        <FieldRow label="Capture">
          <ChoiceGroup<CaptureMode>
            name={`${id}-capture`}
            label="Capture"
            value={capture}
            options={[
              { value: "full", label: "Bodies" },
              { value: "metadata", label: "Metadata only" },
            ]}
            onChange={setCapture}
          />
        </FieldRow>
        <FieldRow
          label="Priority"
          htmlFor={`${id}-priority`}
          issue={issue("priority")}
          note="0 – 100, higher first"
        >
          <TextInput
            id={`${id}-priority`}
            inputMode="numeric"
            className="max-w-24 tabular-nums"
            value={priority}
            invalid={issue("priority") !== null}
            onChange={(event) => setPriority(event.target.value)}
          />
        </FieldRow>
        <FieldRow label="Notes" htmlFor={`${id}-notes`} issue={issue("notes")}>
          <TextArea
            id={`${id}-notes`}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
          />
        </FieldRow>
      </div>
      <ConsoleSection label="Limits">
        <div className="grid gap-x-8 gap-y-4 pt-1 sm:grid-cols-2">
          {LIMITS.map((limit) => {
            const wrong = issue(limit.key);
            return (
              <div key={limit.key} className="flex flex-col gap-1">
                <label
                  htmlFor={`${id}-${limit.key}`}
                  className="text-xs text-muted-foreground"
                >
                  {limit.label}
                </label>
                <TextInput
                  id={`${id}-${limit.key}`}
                  inputMode="text"
                  placeholder="Unlimited"
                  className="tabular-nums"
                  value={limits[limit.key]}
                  invalid={wrong !== null}
                  onChange={(event) =>
                    setLimits({ ...limits, [limit.key]: event.target.value })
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
      <div className="flex gap-2">
        <Button
          type="submit"
          disabled={pending !== null || taken || (touched && !parsed.success)}
        >
          Create key
        </Button>
        <Button asChild variant="ghost">
          <Link href="/keys">Cancel</Link>
        </Button>
      </div>
    </form>
  );
}
