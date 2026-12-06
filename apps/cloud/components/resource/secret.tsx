"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import {
  type Resource,
  type RevealedSecret,
  type SecretVersion,
  secretValueSchema,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { Section } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { Switch } from "@repo/ui/switch";
import { Textarea } from "@repo/ui/textarea";
import { cn } from "@repo/ui/utils";
import { Eye, EyeOff, Plus } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { CodeBlock } from "@/components/console/code-block";
import { CallerIcon } from "@/components/console/glyphs";
import { SuggestInput } from "@/components/console/suggest-input";
import { useNow } from "@/components/console/use-now";
import { completeWhole } from "@/lib/console/complete";
import { shortAge } from "@/lib/console/format";
import { revealRemaining } from "@/lib/console/secret-state";
import { zodMessage } from "@/lib/console/validate";
import { platform } from "@/lib/platform";
import {
  ALL,
  resourceQuery,
  secretsQuery,
  secretVersionsQuery,
} from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import {
  conflictPaths,
  isEtagMismatch,
  refreshAfterWrite,
  useResourceEdit,
} from "./edit-context";

const REVEAL_MS = 30_000;
const MASK = "••••••••••••••••";

interface Revealed {
  secret: RevealedSecret;
  at: number;
}

/**
 * Reveal is an audited POST: the value shows inline for 30 seconds with a
 * countdown and copy, then is dropped from memory.
 */
function useReveal(id: string) {
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const now = useNow(250, revealed !== null);
  const remaining = revealed ? revealRemaining(revealed.at, now, REVEAL_MS) : 0;

  useEffect(() => {
    if (!revealed) return;
    const timer = setTimeout(
      () => setRevealed(null),
      revealed.at + REVEAL_MS - Date.now(),
    );
    return () => clearTimeout(timer);
  }, [revealed]);

  const reveal = async (version?: number) => {
    setPending(true);
    setFailure(null);
    try {
      const secret = await platform.vault.reveal(id, version);
      setRevealed({ secret, at: Date.now() });
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  return {
    revealed,
    remaining,
    pending,
    failure,
    reveal,
    hide: () => setRevealed(null),
  };
}

function RevealedValue({
  revealed,
  remaining,
  onHide,
}: {
  revealed: Revealed;
  remaining: number;
  onHide: () => void;
}) {
  return (
    <div className="flex max-w-2xl min-w-0 flex-col gap-1.5">
      <CodeBlock
        label={`v${revealed.secret.version}`}
        code={revealed.secret.value}
        copyLabel={`Copy v${revealed.secret.version}`}
        maxHeight="max-h-48"
      />
      <div className="flex items-center gap-2">
        <div aria-hidden className="h-px flex-1 overflow-hidden bg-border">
          <div
            className="h-full bg-accent-strong transition-[width] duration-200 ease-linear"
            style={{ width: `${(remaining / (REVEAL_MS / 1000)) * 100}%` }}
          />
        </div>
        <span className="w-7 text-right text-xs tabular-nums text-muted-foreground">
          {remaining}s
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground"
          onClick={onHide}
        >
          <EyeOff />
          Hide
        </Button>
      </div>
    </div>
  );
}

export function SecretValueSection({ resource }: { resource: Resource }) {
  const { revealed, remaining, pending, failure, reveal, hide } = useReveal(
    resource.id,
  );
  const version =
    resource.type === "Deniz.KeyVault/vaults/secrets"
      ? resource.properties.currentVersion
      : null;
  return (
    <Section title="Value">
      {revealed ? (
        <RevealedValue
          revealed={revealed}
          remaining={remaining}
          onHide={hide}
        />
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <code className="font-mono text-xs tracking-wider text-muted-foreground">
            {version === null ? "—" : MASK}
          </code>
          {version !== null ? (
            <span className="text-xs text-muted-foreground">v{version}</span>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            disabled={pending || version === null}
            onClick={() => void reveal()}
          >
            <Eye />
            Reveal
          </Button>
        </div>
      )}
      {failure ? (
        <p role="alert" className="text-xs text-status-critical">
          {failure}
        </p>
      ) : null}
    </Section>
  );
}

function NewVersion({
  resource,
  nextVersion,
  onClose,
}: {
  resource: Resource;
  nextVersion: number;
  onClose: () => void;
}) {
  const { writer, etag, reportConflict } = useResourceEdit();
  const secrets = useQuery(secretsQuery, ALL);
  const currentType =
    resource.type === "Deniz.KeyVault/vaults/secrets"
      ? resource.properties.contentType
      : null;
  const [value, setValue] = useState("");
  const [contentType, setContentType] = useState(currentType ?? "");
  const [masked, setMasked] = useState(true);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const issue = zodMessage(secretValueSchema, value);
  const typeOptions = (secrets.data ?? []).flatMap((secret) =>
    secret.type === "Deniz.KeyVault/vaults/secrets" &&
    secret.properties.contentType
      ? [{ value: secret.properties.contentType }]
      : [],
  );
  const typeChanged = contentType !== (currentType ?? "");

  const submit = async () => {
    if (issue || !writer) return;
    setPending(true);
    setFailure(null);
    try {
      const result = await platform.vault.setSecret(
        resource.id,
        {
          value,
          contentType: typeChanged
            ? contentType === ""
              ? null
              : contentType
            : undefined,
        },
        { ifMatch: etag ?? undefined },
      );
      if (result.kind === "done" && result.resource) {
        resourceQuery.prime(resource.id, {
          data: result.resource,
          etag: result.etag,
        });
      }
      refreshAfterWrite(resource.id);
      secretsQuery.invalidate(ALL);
      setValue("");
      onClose();
    } catch (error) {
      if (isEtagMismatch(error)) {
        reportConflict(await conflictPaths(resource.id, resource));
        setFailure("Changed underneath");
      } else {
        setFailure(errorMessage(error));
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="flex max-w-2xl flex-col gap-3 border-l-2 border-accent pl-4">
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <label
            htmlFor="new-secret-value"
            className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground"
          >
            v{nextVersion}
          </label>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={masked ? "Show value" : "Mask value"}
            className="text-muted-foreground"
            onClick={() => setMasked(!masked)}
          >
            {masked ? <Eye /> : <EyeOff />}
          </Button>
        </div>
        <Textarea
          id="new-secret-value"
          autoFocus
          rows={3}
          spellCheck={false}
          autoComplete="off"
          value={value}
          aria-invalid={touched && issue !== null ? true : undefined}
          onChange={(event) => {
            setValue(event.target.value);
            setTouched(true);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submit();
            } else if (event.key === "Escape") {
              onClose();
            }
          }}
          className={cn(
            "resize-y font-mono text-xs",
            masked && "[-webkit-text-security:disc]",
          )}
        />
        {touched && issue ? (
          <p role="alert" className="text-xs text-status-critical">
            {issue}
          </p>
        ) : null}
      </div>
      <div className="flex max-w-sm flex-col gap-1.5">
        <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
          Content type
        </span>
        <SuggestInput
          aria-label="Content type"
          value={contentType}
          onValueChange={setContentType}
          complete={(text) => completeWhole(text, typeOptions)}
          placeholder="—"
          className="font-mono text-xs"
        />
      </div>
      {!issue ? (
        <ul className="flex flex-col font-mono text-xs leading-5">
          <li>
            <span className="text-status-good">+</span>{" "}
            <span className="text-accent-strong">v{nextVersion}</span>{" "}
            <span className="text-muted-foreground">becomes current</span>
          </li>
          {typeChanged ? (
            <li>
              <span className="text-status-info">~</span>{" "}
              <span className="text-muted-foreground">contentType</span>{" "}
              <span className="text-muted-foreground line-through">
                {currentType ?? "null"}
              </span>{" "}
              →{" "}
              <span className="text-accent-strong">
                {contentType || "null"}
              </span>
            </li>
          ) : null}
        </ul>
      ) : null}
      {failure ? (
        <p role="alert" className="text-xs text-status-critical">
          {failure}
        </p>
      ) : null}
      <div className="flex items-center gap-1">
        <Button
          size="sm"
          disabled={issue !== null || pending || !writer}
          onClick={() => void submit()}
        >
          Add version
        </Button>
        <Button variant="ghost" size="sm" disabled={pending} onClick={onClose}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function VersionRow({
  id,
  version,
  now,
  onChanged,
}: {
  id: string;
  version: SecretVersion;
  now: number;
  onChanged: () => void;
}) {
  const { revealed, remaining, pending, failure, reveal, hide } = useReveal(id);
  const [toggling, setToggling] = useState(false);
  const [toggleFailure, setToggleFailure] = useState<string | null>(null);
  return (
    <li className="flex flex-col border-b border-border/60 py-1.5">
      <div className="grid min-h-8 grid-cols-[3rem_minmax(0,1fr)_auto] items-center gap-x-4 text-[13px] sm:grid-cols-[3rem_5rem_minmax(0,1fr)_6rem_auto]">
        <span className="font-mono text-xs text-accent-strong">
          v{version.version}
        </span>
        <span className="hidden text-xs sm:block">
          {version.current ? (
            <span className="text-status-good">current</span>
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <time dateTime={version.createdAt} title={version.createdAt}>
            {shortAge(version.createdAt, now)}
          </time>
          <CallerIcon caller={version.createdBy} className="size-3" />
          <span className="truncate">{version.createdBy}</span>
        </span>
        <div className="hidden items-center gap-2 text-xs text-muted-foreground sm:flex">
          <Switch
            size="sm"
            checked={version.enabled}
            disabled={toggling}
            aria-label={`v${version.version} enabled`}
            onCheckedChange={async (enabled) => {
              setToggling(true);
              setToggleFailure(null);
              try {
                await platform.vault.setVersionEnabled(
                  id,
                  version.version,
                  enabled,
                );
                onChanged();
              } catch (error) {
                setToggleFailure(errorMessage(error));
              } finally {
                setToggling(false);
              }
            }}
          />
          {version.enabled ? "enabled" : "disabled"}
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="justify-self-end text-muted-foreground"
          disabled={pending || !version.enabled}
          onClick={() => (revealed ? hide() : void reveal(version.version))}
        >
          {revealed ? <EyeOff /> : <Eye />}
          {revealed ? "Hide" : "Reveal"}
        </Button>
      </div>
      {revealed ? (
        <div className="pt-1 pb-2">
          <RevealedValue
            revealed={revealed}
            remaining={remaining}
            onHide={hide}
          />
        </div>
      ) : null}
      {(failure ?? toggleFailure) ? (
        <p role="alert" className="pb-1 text-xs text-status-critical">
          {failure ?? toggleFailure}
        </p>
      ) : null}
    </li>
  );
}

export function SecretVersionsTab({ resource }: { resource: Resource }) {
  const { writer } = useResourceEdit();
  const versions = useQuery(secretVersionsQuery, resource.id);
  const params = useSearchParams();
  // `?compose` opens the composer on arrival: Rotate on the overview links here.
  const [composing, setComposing] = useState(() => params.has("compose"));
  const now = useNow();
  const list = [...(versions.data ?? [])].sort((a, b) => b.version - a.version);
  const highest = list[0]?.version ?? 0;
  const refresh = () => {
    secretVersionsQuery.invalidate(resource.id);
    void versions.reload();
  };

  return (
    <Section
      title="Versions"
      count={list.length}
      actions={
        writer && !composing ? (
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            onClick={() => setComposing(true)}
          >
            <Plus />
            New version
          </Button>
        ) : undefined
      }
    >
      {composing ? (
        <NewVersion
          resource={resource}
          nextVersion={highest + 1}
          onClose={() => {
            setComposing(false);
            refresh();
          }}
        />
      ) : null}
      {versions.loading ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 3 }, (_, index) => (
            <Skeleton key={index} className="h-6" />
          ))}
        </div>
      ) : versions.error ? (
        <p role="alert" className="text-xs text-status-critical">
          {versions.error}
        </p>
      ) : list.length === 0 ? (
        <p className="text-xs text-muted-foreground">—</p>
      ) : (
        <ul className="flex flex-col">
          {list.map((version) => (
            <VersionRow
              key={version.version}
              id={resource.id}
              version={version}
              now={now}
              onChanged={refresh}
            />
          ))}
        </ul>
      )}
    </Section>
  );
}
