"use client";

import { InlineEdit } from "@repo/console/inline-edit";
import { ConsoleSection } from "@repo/console/page";
import { ChoiceGroup, SettingList, SettingRow } from "@repo/console/settings";
import { TypedConfirm } from "@repo/console/typed-confirm";
import { useNow } from "@repo/console/use-now";
import { apiKeyInputSchema, type CaptureMode } from "@repo/llm-core/contract";
import { Button } from "@repo/ui/button";
import { DateTimePicker } from "@repo/ui/date-time-picker";
import { Meter } from "@repo/ui/meter";
import { Switch } from "@repo/ui/switch";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import {
  deleteKey,
  revokeKey,
  rotateKey,
  setKeyEnabled,
  updateKey,
} from "@/app/actions/keys";
import { numberText, parseNumber } from "@/lib/drafts";
import { count, exact, percent } from "@/lib/format";
import {
  KEY_STATE_LABEL,
  type KeyRow,
  keyState,
  LIMITS,
  type LimitKey,
  limitUse,
} from "@/lib/key-model";
import { MultiChoiceInput, NameInput, TextArea } from "./form";
import { useOnHide } from "./fresh-form";
import { fromLocalText, localText } from "./local-time";
import { SecretOnce } from "./secret-once";
import { Dot } from "./status";
import { useZone } from "./time";
import { commit, useRun } from "./use-run";

export function KeyStateLine({ apiKey }: { apiKey: KeyRow }) {
  const state = keyState(apiKey, useNow(30_000));
  return (
    <span className="inline-flex items-center gap-1.5">
      <Dot
        fill={
          state === "active"
            ? "bg-status-good"
            : state === "disabled"
              ? "bg-muted-foreground/40"
              : "bg-status-critical"
        }
        pulse={apiKey.usage.live > 0}
      />
      {KEY_STATE_LABEL[state]}
      {apiKey.usage.live > 0 ? ` · ${apiKey.usage.live} running` : null}
    </span>
  );
}

export function KeySwitch({ apiKey }: { apiKey: KeyRow }) {
  const { run, pending } = useRun();
  if (apiKey.revokedAt !== null) return null;
  return (
    <Switch
      aria-label="Enabled"
      checked={apiKey.enabled}
      disabled={pending !== null}
      onCheckedChange={(enabled) =>
        void run("enabled", () => setKeyEnabled(apiKey.id, enabled))
      }
    />
  );
}

function limitIssue(key: LimitKey, draft: string): string | null {
  const value = parseNumber(draft);
  if (Number.isNaN(value)) return "Not a number";
  const parsed = apiKeyInputSchema.shape[key].safeParse(value);
  return parsed.success ? null : (parsed.error.issues[0]?.message ?? "Invalid");
}

/** Every limit with what the open window has used of it; the number edits in place. */
export function KeyLimitsEditor({ apiKey }: { apiKey: KeyRow }) {
  const use = new Map(limitUse(apiKey).map((entry) => [entry.key, entry.used]));
  return (
    <ConsoleSection label="Limits">
      <dl className="-mt-1 flex flex-col">
        {LIMITS.map((limit) => {
          const value = apiKey[limit.key];
          const used = use.get(limit.key);
          const share = value && used !== undefined ? used / value : null;
          return (
            <div
              key={limit.key}
              className="grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-1 border-b border-border/60 py-1.5 sm:grid-cols-[13rem_minmax(0,1fr)_9rem_8rem]"
            >
              <dt className="text-[13px] text-muted-foreground">
                {limit.label}
              </dt>
              <dd className="order-3 col-span-2 sm:order-none sm:col-span-1">
                {share === null ? null : (
                  <Meter
                    value={share}
                    tone={
                      share >= 1
                        ? "critical"
                        : share >= 0.8
                          ? "warning"
                          : "default"
                    }
                  />
                )}
              </dd>
              <dd className="order-4 col-span-2 text-xs tabular-nums text-muted-foreground sm:order-none sm:col-span-1 sm:text-right">
                {used === undefined
                  ? null
                  : `${count(used)} used${share === null ? "" : ` · ${percent(share)}`}`}
              </dd>
              <dd className="flex min-w-24 justify-end text-right tabular-nums">
                <InlineEdit
                  label={limit.label}
                  value={numberText(value)}
                  placeholder="Unlimited"
                  validate={(draft) => limitIssue(limit.key, draft)}
                  display={
                    value === null ? (
                      <span className="text-muted-foreground">Unlimited</span>
                    ) : (
                      exact(value)
                    )
                  }
                  onCommit={(draft) =>
                    commit(
                      updateKey(apiKey.id, { [limit.key]: parseNumber(draft) }),
                    )
                  }
                />
              </dd>
            </div>
          );
        })}
      </dl>
    </ConsoleSection>
  );
}

export function KeySettings({
  apiKey,
  models,
  tags,
  names,
}: {
  apiKey: KeyRow;
  models: string[];
  tags: string[];
  /** Of the other keys. */
  names: string[];
}) {
  const id = useId();
  const { run, pending } = useRun();
  const zone = useZone();
  const [notes, setNotes] = useState(apiKey.notes);
  const shape = apiKeyInputSchema.shape;
  return (
    <SettingList>
      <SettingRow label="Name">
        <InlineEdit
          className="max-w-none"
          label="name"
          value={apiKey.name}
          validate={(draft) => {
            if (names.includes(draft.trim())) return "Already a key";
            const parsed = shape.name.safeParse(draft);
            return parsed.success
              ? null
              : (parsed.error.issues[0]?.message ?? "Invalid");
          }}
          onCommit={(name) => commit(updateKey(apiKey.id, { name }))}
        />
      </SettingRow>
      <SettingRow label="Models" htmlFor={`${id}-models`}>
        <div className="sm:w-72">
          <MultiChoiceInput
            id={`${id}-models`}
            value={apiKey.models}
            placeholder="All"
            options={[...new Set([...models, ...apiKey.models])].map(
              (model) => ({ value: model, label: model }),
            )}
            onChange={(next) =>
              void run("models", () => updateKey(apiKey.id, { models: next }))
            }
          />
        </div>
      </SettingRow>
      <SettingRow label="Tags" htmlFor={`${id}-tags`}>
        <div className="sm:w-72">
          <NameInput
            id={`${id}-tags`}
            multiple
            value={apiKey.tags}
            known={tags}
            accept={(tag) => shape.tags.safeParse([tag]).success}
            onChange={(next) =>
              void run("tags", () => updateKey(apiKey.id, { tags: next }))
            }
          />
        </div>
      </SettingRow>
      <SettingRow label="Capture">
        <ChoiceGroup<CaptureMode>
          name={`${id}-capture`}
          label="Capture"
          value={apiKey.capture}
          disabled={pending !== null}
          options={[
            { value: "full", label: "Bodies" },
            { value: "metadata", label: "Metadata only" },
          ]}
          onChange={(capture) =>
            void run("capture", () => updateKey(apiKey.id, { capture }))
          }
        />
      </SettingRow>
      <SettingRow label="Priority">
        <InlineEdit
          className="max-w-none"
          label="priority"
          inputMode="numeric"
          value={String(apiKey.priority)}
          validate={(draft) => {
            const parsed = shape.priority.safeParse(parseNumber(draft));
            return parsed.success ? null : "0 – 100";
          }}
          onCommit={(draft) =>
            commit(
              updateKey(apiKey.id, {
                priority: parseNumber(draft) ?? Number.NaN,
              }),
            )
          }
        />
      </SettingRow>
      <SettingRow label="Expires">
        <DateTimePicker
          value={zone === undefined ? localText(apiKey.expiresAt) : ""}
          aria-label="Expires"
          placeholder="Never"
          clearable
          className="h-8 sm:w-72"
          onValueChange={(value) =>
            void run("expires", () =>
              updateKey(apiKey.id, { expiresAt: fromLocalText(value ?? "") }),
            )
          }
        />
      </SettingRow>
      <div className="flex flex-col gap-2 py-4">
        <label
          htmlFor={`${id}-notes`}
          className="text-[13px] font-medium text-accent-strong"
        >
          Notes
        </label>
        <TextArea
          id={`${id}-notes`}
          value={notes}
          maxLength={2000}
          onChange={(event) => setNotes(event.target.value)}
        />
        {notes === apiKey.notes ? null : (
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={pending !== null}
              onClick={() =>
                void run("notes", () => updateKey(apiKey.id, { notes }))
              }
            >
              Save
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setNotes(apiKey.notes)}
            >
              Cancel
            </Button>
          </div>
        )}
      </div>
    </SettingList>
  );
}

type Danger = "rotate" | "revoke" | "delete";
const DANGER: Record<Danger, { label: string; title: string }> = {
  rotate: { label: "Rotate", title: "Rotate" },
  revoke: { label: "Revoke", title: "Revoke" },
  delete: { label: "Delete", title: "Delete" },
};

export function KeyDanger({
  apiKey,
  base,
  model,
  requests,
}: {
  apiKey: KeyRow;
  base: string;
  model: string;
  requests: number;
}) {
  const router = useRouter();
  const { run, pending } = useRun();
  const [asking, setAsking] = useState<Danger | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const revoked = apiKey.revokedAt !== null;
  useOnHide(() => {
    setSecret(null);
    setAsking(null);
  });

  const act = async (action: Danger) => {
    if (action === "rotate") {
      const result = await run("rotate", () => rotateKey(apiKey.id));
      if (result) setSecret(result.secret);
    } else if (action === "revoke")
      await run("revoke", () => revokeKey(apiKey.id), "Revoked");
    else {
      const result = await run("delete", () => deleteKey(apiKey.id), "Deleted");
      if (result !== undefined) router.push("/keys");
      return;
    }
    setAsking(null);
  };

  const rows: { action: Danger; detail: string }[] = [
    ...(revoked
      ? []
      : ([
          { action: "rotate", detail: `${apiKey.prefix}… stops working` },
          { action: "revoke", detail: "Cannot be undone" },
        ] as const)),
    { action: "delete", detail: `${exact(requests)} traces stay` },
  ];
  return (
    <>
      {secret ? <SecretOnce secret={secret} base={base} model={model} /> : null}
      <ConsoleSection label="Danger">
        <SettingList>
          {rows.map(({ action, detail }) => (
            <SettingRow
              key={action}
              label={DANGER[action].label}
              detail={detail}
            >
              <Button
                size="sm"
                variant={action === "rotate" ? "outline" : "destructive"}
                disabled={pending !== null}
                onClick={() => setAsking(action)}
              >
                {DANGER[action].label}
              </Button>
            </SettingRow>
          ))}
        </SettingList>
      </ConsoleSection>
      <TypedConfirm
        open={asking !== null}
        onOpenChange={(open) => {
          if (!open) setAsking(null);
        }}
        title={asking ? `${DANGER[asking].title} ${apiKey.name}` : ""}
        keyword={apiKey.name}
        actionLabel={asking ? DANGER[asking].label : ""}
        pending={pending !== null}
        onConfirm={() => {
          if (asking) void act(asking);
        }}
      >
        {apiKey.usage.live > 0 ? (
          <p>{apiKey.usage.live} requests are running on it.</p>
        ) : null}
      </TypedConfirm>
    </>
  );
}
