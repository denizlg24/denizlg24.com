"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { deployApi } from "@repo/cloud-ui/deploy/api";
import type { ResourceCredentials } from "@repo/schemas/cloud";
import type { Resource } from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { useCopy } from "@repo/ui/copy-button";
import { Section } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { Stat, StatGroup } from "@repo/ui/stat";
import { cn } from "@repo/ui/utils";
import { Check, Copy, Eye, EyeOff, Loader2 } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useNow } from "@/components/console/use-now";
import { useResourceReferences } from "@/components/resource/references";
import {
  backingLookup,
  type ConnectSnippet,
  connectSnippets,
  findBacking,
  HIDDEN_HOST,
  previewUrl,
  SECRET_MASK,
  snippetInput,
} from "@/lib/console/connect";
import { formatBytes } from "@/lib/console/format";
import { resourceFacts } from "@/lib/console/resource-facts";
import {
  backingResourcesQuery,
  bucketUsageQuery,
  mongoDatabasesQuery,
  pgDatabasesQuery,
} from "@/lib/overview-queries";
import { useQuery } from "@/lib/platform-store";
import { LinkedResources } from "./linked";

const REVEAL_MS = 60_000;

interface Revealed {
  credentials: ResourceCredentials;
  at: number;
}

/**
 * The backing resource is looked up from the deploy API's list; revealing its
 * credentials is the existing audited POST, held for a minute then dropped.
 */
function useCredentials(resource: Resource) {
  const lookup = backingLookup(resource);
  const candidates = useQuery(backingResourcesQuery, lookup?.kind ?? null);
  const backing =
    lookup && candidates.data ? findBacking(candidates.data, lookup) : null;
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const now = useNow(500, revealed !== null);

  useEffect(() => {
    if (!revealed) return;
    const timer = setTimeout(
      () => setRevealed(null),
      revealed.at + REVEAL_MS - Date.now(),
    );
    return () => clearTimeout(timer);
  }, [revealed]);

  const reveal = async (): Promise<ResourceCredentials | null> => {
    if (revealed) return revealed.credentials;
    if (!backing) return null;
    setPending(true);
    setFailure(null);
    try {
      const credentials = await deployApi.resourceCredentials(backing.id);
      setRevealed({ credentials, at: Date.now() });
      return credentials;
    } catch (error) {
      setFailure(errorMessage(error));
      return null;
    } finally {
      setPending(false);
    }
  };

  return {
    available: backing !== null,
    resolving: lookup !== null && candidates.loading,
    credentials: revealed?.credentials ?? null,
    remaining: revealed
      ? Math.max(0, revealed.at + REVEAL_MS - now) / REVEAL_MS
      : 0,
    pending,
    failure,
    reveal,
    hide: () => setRevealed(null),
  };
}

type Credentials = ReturnType<typeof useCredentials>;

/** Masked parts read quieter than the parts the registry already knows. */
function Highlighted({ text }: { text: string }) {
  const parts = text.split(new RegExp(`(${SECRET_MASK}|${HIDDEN_HOST})`));
  return (
    <>
      {parts.map((part, index) =>
        part === SECRET_MASK || part === HIDDEN_HOST ? (
          <span key={index} className="text-muted-foreground/70">
            {part}
          </span>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </>
  );
}

function CopyRevealed({
  label,
  credentials,
  text,
}: {
  label: string;
  credentials: Credentials;
  /** The text to copy once credentials are known. */
  text: (revealed: ResourceCredentials | null) => string | null;
}) {
  const { copied, failed, copy } = useCopy();
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={failed ? "Clipboard unavailable" : label}
      disabled={credentials.pending}
      className="text-muted-foreground"
      onClick={async () => {
        const revealed = await credentials.reveal();
        const value = text(revealed);
        if (value) await copy(value);
      }}
    >
      {copied ? (
        <Check className="text-status-good" />
      ) : (
        <Copy className={cn(failed && "text-destructive")} />
      )}
    </Button>
  );
}

function ConnectionString({
  resource,
  credentials,
}: {
  resource: Resource;
  credentials: Credentials;
}) {
  const shown = credentials.credentials?.url ?? previewUrl(resource) ?? "";
  const revealed = credentials.credentials !== null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-center gap-1 rounded-md bg-surface/70 py-1 pr-1 pl-3 dark:bg-surface/80">
        <code
          className={cn(
            "min-w-0 flex-1 overflow-x-auto py-1.5 font-mono text-[13px] whitespace-nowrap text-accent-strong [scrollbar-width:none]",
            revealed && "animate-in fade-in-0 duration-300",
          )}
        >
          <Highlighted text={shown} />
        </code>
        {credentials.available ? (
          <>
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              disabled={credentials.pending}
              onClick={() =>
                revealed ? credentials.hide() : void credentials.reveal()
              }
            >
              {credentials.pending ? (
                <Loader2 className="animate-spin" />
              ) : revealed ? (
                <EyeOff />
              ) : (
                <Eye />
              )}
              <span className="hidden sm:inline">
                {revealed ? "Hide" : "Reveal"}
              </span>
            </Button>
            <CopyRevealed
              label="Copy connection string"
              credentials={credentials}
              text={(value) => value?.url ?? null}
            />
          </>
        ) : null}
      </div>
      {revealed ? (
        <div aria-hidden className="h-px overflow-hidden bg-border">
          <div
            className="h-full bg-accent-strong transition-[width] duration-500 ease-linear"
            style={{ width: `${credentials.remaining * 100}%` }}
          />
        </div>
      ) : null}
      {credentials.failure ? (
        <p role="alert" className="text-xs text-status-critical">
          {credentials.failure}
        </p>
      ) : !credentials.available && !credentials.resolving ? (
        <p className="text-xs text-muted-foreground">No credentials</p>
      ) : null}
    </div>
  );
}

const LANGUAGE_TAG: Record<ConnectSnippet["language"], string> = {
  env: "env",
  shell: "shell",
  ts: "ts",
  prisma: "prisma",
};

function Snippets({
  resource,
  credentials,
}: {
  resource: Resource;
  credentials: Credentials;
}) {
  const snippets = connectSnippets(
    resource.type,
    snippetInput(resource, credentials.credentials),
  );
  const [active, setActive] = useState(snippets[0]?.id ?? "");
  const current =
    snippets.find((snippet) => snippet.id === active) ?? snippets[0];
  if (!current) return null;
  return (
    <Section title="Connect">
      <div className="flex min-w-0 flex-col rounded-md bg-surface/70 dark:bg-surface/80">
        <div className="flex h-9 items-stretch gap-4 border-b border-border/60 pr-1 pl-3">
          <div
            role="tablist"
            aria-label="Snippet"
            className="flex min-w-0 flex-1 items-stretch gap-4 overflow-x-auto [scrollbar-width:none]"
          >
            {snippets.map((snippet) => (
              <button
                key={snippet.id}
                type="button"
                role="tab"
                aria-selected={snippet.id === current.id}
                onClick={() => setActive(snippet.id)}
                className={cn(
                  "relative -mb-px shrink-0 text-xs transition-colors after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 focus-visible:outline-none focus-visible:after:bg-accent",
                  snippet.id === current.id
                    ? "font-medium text-accent-strong after:bg-accent-strong"
                    : "text-muted-foreground hover:text-accent-strong",
                )}
              >
                {snippet.label}
              </button>
            ))}
          </div>
          <span className="hidden shrink-0 self-center text-[10px] font-medium tracking-[0.08em] text-muted-foreground/80 uppercase sm:block">
            {LANGUAGE_TAG[current.language]}
          </span>
          <span className="self-center">
            <CopyRevealed
              label={`Copy ${current.label}`}
              credentials={credentials}
              text={(revealed) =>
                connectSnippets(
                  resource.type,
                  snippetInput(resource, revealed),
                ).find((snippet) => snippet.id === current.id)?.code ?? null
              }
            />
          </span>
        </div>
        <pre
          role="tabpanel"
          className="max-h-72 overflow-auto py-3 pr-3 pl-3 font-mono text-xs leading-5 whitespace-pre text-accent-strong [scrollbar-width:thin]"
        >
          <code key={current.id} className="animate-in fade-in-0 duration-200">
            <Highlighted text={current.code} />
          </code>
        </pre>
      </div>
    </Section>
  );
}

function SizeStat({ resource }: { resource: Resource }) {
  const isPg = resource.type === "Deniz.Data/postgresDatabases";
  const isMongo = resource.type === "Deniz.Data/mongoDatabases";
  const isBucket = resource.type === "Deniz.Storage/buckets";
  const pg = useQuery(pgDatabasesQuery, isPg ? "all" : null);
  const mongo = useQuery(mongoDatabasesQuery, isMongo ? "all" : null);
  const buckets = useQuery(bucketUsageQuery, isBucket ? "all" : null);

  if (isPg || isMongo) {
    const query = isPg ? pg : mongo;
    const database =
      resource.type === "Deniz.Data/postgresDatabases" ||
      resource.type === "Deniz.Data/mongoDatabases"
        ? resource.properties.database
        : "";
    const row = (query.data ?? []).find((entry) => entry.name === database);
    return (
      <Stat
        label="Size"
        value={
          query.loading ? (
            <Skeleton className="h-6 w-16" />
          ) : row ? (
            formatBytes(row.sizeBytes)
          ) : (
            "—"
          )
        }
        tone={row ? "default" : "muted"}
      />
    );
  }
  if (resource.type === "Deniz.Storage/buckets") {
    const row = (buckets.data ?? []).find(
      (entry) => entry.name === resource.properties.bucket,
    );
    return (
      <>
        <Stat
          label="Size"
          value={
            buckets.loading ? (
              <Skeleton className="h-6 w-16" />
            ) : row ? (
              formatBytes(row.totalSizeBytes)
            ) : (
              "—"
            )
          }
          tone={row ? "default" : "muted"}
        />
        <Stat
          label="Objects"
          value={row ? row.objectCount.toLocaleString() : "—"}
          tone={row ? "default" : "muted"}
        />
      </>
    );
  }
  return null;
}

function Facts({ resource, extra }: { resource: Resource; extra?: ReactNode }) {
  return (
    <StatGroup className="sm:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]">
      <SizeStat resource={resource} />
      {extra}
      {resourceFacts(resource).map((fact) => (
        <Stat
          key={fact.label}
          label={fact.label}
          tone={fact.muted ? "muted" : "default"}
          value={
            fact.mono ? (
              <span className="font-mono text-base break-all">
                {fact.value}
              </span>
            ) : (
              fact.value
            )
          }
        />
      ))}
    </StatGroup>
  );
}

/**
 * Postgres, Mongo, Redis, buckets and search indexes: the connection string
 * first (masked until revealed), the figures that matter, ready-to-paste
 * snippets, then what uses it.
 */
export function ConnectOverview({ resource }: { resource: Resource }) {
  const credentials = useCredentials(resource);
  const { usedBy, loading } = useResourceReferences(resource.id);
  const consumers = new Set(usedBy.map((reference) => reference.from)).size;
  return (
    <div className="flex flex-col gap-12">
      <section aria-label="Connection" className="flex flex-col gap-8">
        <ConnectionString resource={resource} credentials={credentials} />
        <Facts
          resource={resource}
          extra={
            <Stat
              label="Used by"
              value={loading ? "—" : consumers}
              tone={consumers > 0 ? "default" : "muted"}
            />
          }
        />
      </section>
      <Snippets resource={resource} credentials={credentials} />
      <LinkedResources
        title="Used by"
        references={usedBy}
        direction="usedBy"
        loading={loading}
        selfId={resource.id}
      />
    </div>
  );
}

export { Facts as ResourceFactsRow };
