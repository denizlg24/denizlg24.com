"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { Combobox } from "@repo/console/combobox";
import { INPUT_CLASS } from "@repo/console/inline-edit";
import type {
  OAuthClientCredentials,
  OAuthClientKind,
  OAuthClientSummary,
  OAuthResourceSummary,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { CopyButton } from "@repo/ui/copy-button";
import { cn } from "@repo/ui/utils";
import { Check, Loader2, Plus, X } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

export const KIND_LABELS: Record<OAuthClientKind, string> = {
  web: "Web app",
  native: "Native app",
  service: "Service",
  dynamic: "Registered itself",
};

const MAX_REDIRECTS = 10;
const MAX_RESOURCES = 10;

export function resourceName(
  identifier: string,
  resources: readonly OAuthResourceSummary[],
): string {
  return (
    resources.find((resource) => resource.identifier === identifier)?.name ??
    identifier
  );
}

/** A secret can only be rotated where one exists and the client is live. */
export function canRotate(client: OAuthClientSummary): boolean {
  return (
    client.kind !== "dynamic" && client.kind !== "native" && !client.disabled
  );
}

export function clientName(client: OAuthClientSummary): string {
  return client.name ?? client.clientId;
}

type RedirectKind = "web" | "native";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The API's redirect rules, so a refusal shows while typing: no fragment or
 * credentials; https everywhere except loopback, which must be plain http and
 * only for native clients; native clients may also use a private-use scheme.
 */
export function redirectRefusal(
  uri: string,
  kind: RedirectKind,
): string | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return "Not a full URL";
  }
  if (uri.includes("#") || url.username || url.password) {
    return "No fragment or credentials";
  }
  const loopback = LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol === "https:") {
    return loopback ? "Loopback must use http" : null;
  }
  if (url.protocol === "http:") {
    if (kind === "native" && loopback) return null;
    return kind === "native"
      ? "http only on loopback (127.0.0.1, localhost)"
      : "Web clients need https";
  }
  return kind === "native" ? null : "Web clients need https";
}

function redirectIssue(
  draft: string,
  existing: readonly string[],
  kind: RedirectKind,
): string | null {
  const value = draft.trim();
  if (!value) return null;
  const refusal = redirectRefusal(value, kind);
  if (refusal) return refusal;
  if (existing.includes(value)) return "Already listed";
  if (existing.length >= MAX_REDIRECTS) return `At most ${MAX_REDIRECTS}`;
  return null;
}

/**
 * A list of redirect URIs with an add row. Each add and remove goes straight
 * to `onAdd`/`onRemove`; a rejected one keeps the draft and says why. The
 * last URI cannot be removed: web and native clients need one.
 */
export function RedirectListEditor({
  kind,
  uris,
  onAdd,
  onRemove,
  disabled = false,
  suggestion,
  invalid,
}: {
  kind: RedirectKind;
  uris: readonly string[];
  onAdd: (uri: string) => Promise<void> | void;
  onRemove: (uri: string) => Promise<void> | void;
  disabled?: boolean;
  /** A one-click default, offered while the list is empty. */
  suggestion?: string;
  /** Marks the add field invalid (an empty list in a form). */
  invalid?: boolean;
}) {
  const inputId = useId();
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const issue = redirectIssue(draft, uris, kind);

  const run = async (key: string, action: () => Promise<void> | void) => {
    setPending(key);
    setFailure(null);
    try {
      await action();
      return true;
    } catch (error) {
      setFailure(errorMessage(error));
      return false;
    } finally {
      setPending(null);
    }
  };

  const add = async (value: string) => {
    const uri = value.trim();
    if (!uri || redirectIssue(uri, uris, kind)) return;
    if (await run(`add:${uri}`, () => onAdd(uri))) setDraft("");
  };

  const message = issue ?? failure;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {uris.length > 0 ? (
        <ul className="flex flex-col divide-y divide-border/60 border-y border-border/60">
          {uris.map((uri) => (
            <li key={uri} className="flex min-h-8 items-center gap-2">
              <code
                className={cn(
                  "min-w-0 flex-1 truncate font-mono text-xs",
                  redirectRefusal(uri, kind)
                    ? "text-status-critical"
                    : "text-accent-strong",
                )}
                title={redirectRefusal(uri, kind) ?? undefined}
              >
                {uri}
              </code>
              {pending === `remove:${uri}` ? (
                <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Remove ${uri}`}
                  disabled={disabled || pending !== null || uris.length === 1}
                  onClick={() => void run(`remove:${uri}`, () => onRemove(uri))}
                >
                  <X />
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex min-w-0 items-center gap-1.5">
        <label htmlFor={inputId} className="sr-only">
          Add redirect URI
        </label>
        <input
          id={inputId}
          value={draft}
          inputMode="url"
          spellCheck={false}
          autoComplete="off"
          placeholder={
            kind === "native"
              ? "http://127.0.0.1/callback or com.example.app:/cb"
              : "https://app.example.com/callback"
          }
          disabled={disabled || pending !== null}
          aria-invalid={message !== null || invalid ? true : undefined}
          onChange={(event) => {
            setDraft(event.target.value);
            setFailure(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void add(draft);
            }
          }}
          className={cn(INPUT_CLASS, "h-8 font-mono text-xs")}
        />
        <Button
          type="button"
          variant="outline"
          disabled={
            disabled || !draft.trim() || issue !== null || pending !== null
          }
          onClick={() => void add(draft)}
        >
          {pending?.startsWith("add:") ? (
            <Loader2 className="animate-spin" />
          ) : (
            <Plus />
          )}
          Add
        </Button>
      </div>
      {message ? (
        <p role="alert" className="text-xs text-status-critical">
          {message}
        </p>
      ) : uris.length === 0 && suggestion ? (
        <button
          type="button"
          disabled={disabled}
          onClick={() => void add(suggestion)}
          className="w-fit text-left text-xs text-muted-foreground underline-offset-4 hover:text-accent-strong hover:underline"
        >
          Use <span className="font-mono">{suggestion}</span>
        </button>
      ) : null}
    </div>
  );
}

/**
 * The resources (APIs) a client's tokens are good for: chosen rows with a
 * remove button, and a searchable picker. `onChange` gets the whole list.
 */
export function ResourceSelect({
  resources,
  value,
  onChange,
  disabled = false,
  noun = "resource",
  invalid,
}: {
  resources: readonly OAuthResourceSummary[];
  value: readonly string[];
  onChange: (next: string[]) => Promise<void> | void;
  disabled?: boolean;
  noun?: string;
  invalid?: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const apply = async (next: string[]) => {
    if (next.length === 0 || next.length > MAX_RESOURCES) return;
    setPending(true);
    setFailure(null);
    try {
      await onChange(next);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {value.length > 0 ? (
        <ul className="flex flex-col divide-y divide-border/60 border-y border-border/60">
          {value.map((identifier) => (
            <li key={identifier} className="flex min-h-8 items-center gap-3">
              <span className="shrink-0 text-[13px] text-accent-strong">
                {resourceName(identifier, resources)}
              </span>
              <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
                {identifier}
              </code>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`Remove ${resourceName(identifier, resources)}`}
                disabled={disabled || pending || value.length === 1}
                onClick={() =>
                  void apply(value.filter((entry) => entry !== identifier))
                }
              >
                <X />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-center gap-2">
        <Combobox
          multiple
          options={resources.map((resource) => ({
            value: resource.identifier,
            label: resource.name,
            keywords: [resource.identifier],
            hint: <span className="font-mono">{resource.identifier}</span>,
          }))}
          value={value}
          onChange={(next) => {
            if (next.length === 0) {
              setFailure(`Keep at least one ${noun}`);
              return;
            }
            void apply(next);
          }}
          placeholder={`Search ${noun}s`}
          contentClassName="w-96"
          trigger={
            <Button
              type="button"
              variant="outline"
              disabled={disabled || pending || resources.length === 0}
              aria-invalid={invalid ? true : undefined}
            >
              {pending ? <Loader2 className="animate-spin" /> : <Plus />}
              {value.length === 0 ? `Choose ${noun}s` : `Add ${noun}`}
            </Button>
          }
        />
        {resources.length === 0 ? (
          <span className="text-xs text-muted-foreground">No {noun}s</span>
        ) : null}
      </div>
      {failure ? (
        <p role="alert" className="text-xs text-status-critical">
          {failure}
        </p>
      ) : null}
    </div>
  );
}

function CredentialLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex min-w-0 items-center gap-2 rounded-sm bg-surface/70 py-1.5 pr-1.5 pl-3 dark:bg-surface/80">
        <code className="min-w-0 flex-1 truncate font-mono text-[13px] text-accent-strong select-all">
          {value}
        </code>
        <CopyButton value={value} label={`Copy ${label.toLowerCase()}`} />
      </div>
    </div>
  );
}

/**
 * Fresh credentials, inline on the page. A secret is shown once, so it stays
 * until it is acknowledged.
 */
export function CredentialsReveal({
  title,
  credentials,
  onDone,
  children,
}: {
  title: ReactNode;
  credentials: OAuthClientCredentials;
  onDone: () => void;
  children?: ReactNode;
}) {
  const secret = credentials.clientSecret;
  return (
    <div
      role="status"
      className="flex max-w-2xl flex-col gap-4 border-l-2 border-status-good pl-4 duration-300 animate-in fade-in-0 slide-in-from-top-1"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="flex items-center gap-1.5 text-[13px] font-medium text-accent-strong">
          <Check className="size-3.5 text-status-good" />
          {title}
        </span>
        {secret !== null ? (
          <span className="text-[11px] font-medium tracking-[0.08em] text-status-warning uppercase">
            Secret shown once
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">
            No secret · PKCE
          </span>
        )}
      </div>
      <CredentialLine label="Client id" value={credentials.clientId} />
      {secret !== null ? (
        <CredentialLine label="Client secret" value={secret} />
      ) : null}
      {children}
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onDone}>
          {secret !== null ? "I've stored it" : "Done"}
        </Button>
      </div>
    </div>
  );
}
