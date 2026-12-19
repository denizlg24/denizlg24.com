"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { usePoll } from "@repo/cloud-ui/use-poll";
import { matchesQuery } from "@repo/console/search";
import { type AudiencePolicy, audienceEmail } from "@repo/schemas/cloud";
import { Autocomplete, type AutocompleteOption } from "@repo/ui/autocomplete";
import { Button } from "@repo/ui/button";
import { Loader2, Plus, X } from "lucide-react";
import { useId, useState } from "react";
import { audiencesApi } from "@/lib/audiences-api";
import { ShowMore } from "./parts";

export const MFA_LABELS: Record<AudiencePolicy["mfa"], string> = {
  optional: "Optional",
  required: "Required",
  unenrolled: "Only without 2FA",
};

export const ACCESS_LABELS: Record<AudiencePolicy["access"], string> = {
  open: "Any account",
  emails: "Listed emails",
};

const MAX_AUDIENCE_EMAILS = 2000;
const PAGE = 50;

/** Splits pasted or typed text into valid and invalid addresses. */
function parseAddresses(raw: string): { good: string[]; bad: string[] } {
  const parts = raw.split(/[\s,;]+/).filter(Boolean);
  const good: string[] = [];
  const bad: string[] = [];
  for (const part of parts) {
    const parsed = audienceEmail.safeParse(part);
    if (parsed.success) good.push(parsed.data);
    else bad.push(part);
  }
  return { good, bad };
}

/**
 * An audience's address list: add one or paste many, remove one, search
 * when it grows. Every change goes through `onChange` with the whole list.
 */
export function EmailListEditor({
  emails,
  onChange,
  disabled = false,
}: {
  emails: readonly string[];
  onChange: (next: string[]) => Promise<void> | void;
  disabled?: boolean;
}) {
  const inputId = useId();
  const people = usePoll(audiencesApi.people, null);
  const [draft, setDraft] = useState("");
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [pending, setPending] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const byEmail = new Map(people.data?.map((person) => [person.email, person]));
  const options: AutocompleteOption[] = (people.data ?? [])
    .filter((person) => !emails.includes(person.email))
    .map((person) => ({
      value: person.email,
      detail: person.name ?? undefined,
      meta: person.account ? "Has account" : undefined,
    }));

  const apply = async (key: string, next: string[]) => {
    if (next.length > MAX_AUDIENCE_EMAILS) {
      setFailure(`At most ${MAX_AUDIENCE_EMAILS} addresses`);
      return false;
    }
    setPending(key);
    setFailure(null);
    try {
      await onChange(next);
      return true;
    } catch (error) {
      setFailure(errorMessage(error));
      return false;
    } finally {
      setPending(null);
    }
  };

  const add = async (raw: string) => {
    const { good, bad } = parseAddresses(raw);
    const fresh = good.filter((email) => !emails.includes(email));
    if (bad.length) setFailure(`Not a valid address: ${bad.join(", ")}`);
    if (fresh.length === 0) {
      setDraft(bad.join(" "));
      return;
    }
    const ok = await apply("add", [...new Set([...emails, ...fresh])].sort());
    if (ok) {
      setDraft(bad.join(" "));
      if (bad.length) setFailure(`Not a valid address: ${bad.join(", ")}`);
    }
  };

  const visible = emails.filter((email) =>
    matchesQuery(filter, [email, byEmail.get(email)?.name]),
  );
  const shown = visible.slice(0, limit);
  const draftValid = audienceEmail.safeParse(draft).success;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <label htmlFor={inputId} className="sr-only">
          Add email
        </label>
        <div className="min-w-0 flex-1">
          <Autocomplete
            id={inputId}
            type="text"
            inputMode="email"
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            placeholder="Add by email, or paste a list"
            disabled={disabled || pending !== null}
            value={draft}
            onValueChange={(value) => {
              setDraft(value);
              setFailure(null);
            }}
            onPick={(value) => void add(value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && draftValid) {
                event.preventDefault();
                void add(draft);
              }
            }}
            onPaste={(event) => {
              const text = event.clipboardData.getData("text");
              if (/[\s,;]/.test(text.trim())) {
                event.preventDefault();
                void add(text);
              }
            }}
            options={options}
          />
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={disabled || !draft.trim() || pending !== null}
          onClick={() => void add(draft)}
        >
          {pending === "add" ? <Loader2 className="animate-spin" /> : <Plus />}
          Add
        </Button>
      </div>
      {failure ? (
        <p role="alert" className="text-xs text-status-critical">
          {failure}
        </p>
      ) : null}
      {emails.length > 10 ? (
        <input
          type="search"
          aria-label="Filter addresses"
          placeholder={`Filter ${emails.length} addresses`}
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value);
            setLimit(PAGE);
          }}
          className="h-7 w-full rounded-md bg-surface/70 px-2 text-[13px] text-accent-strong outline-none placeholder:text-muted-foreground sm:w-64 dark:bg-surface"
        />
      ) : null}
      {emails.length > 0 ? (
        <ul className="flex flex-col divide-y divide-border/60 border-y border-border/60">
          {shown.map((email) => {
            const person = byEmail.get(email);
            return (
              <li key={email} className="flex min-h-9 items-center gap-3">
                <span className="flex min-w-0 flex-1 flex-col md:flex-row md:items-baseline md:gap-2">
                  <span className="truncate text-[13px] text-accent-strong">
                    {email}
                  </span>
                  {person?.name ? (
                    <span className="truncate text-xs text-muted-foreground">
                      {person.name}
                    </span>
                  ) : null}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {person?.account ? "account" : "no account"}
                </span>
                {pending === `remove:${email}` ? (
                  <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Remove ${email}`}
                    disabled={disabled || pending !== null}
                    onClick={() =>
                      void apply(
                        `remove:${email}`,
                        emails.filter((entry) => entry !== email),
                      )
                    }
                  >
                    <X />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      {visible.length > shown.length ? (
        <ShowMore
          remaining={visible.length - shown.length}
          step={PAGE}
          onMore={() => setLimit((current) => current + PAGE)}
        />
      ) : null}
    </div>
  );
}
