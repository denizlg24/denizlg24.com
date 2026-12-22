"use client";

import { API_BASE_URL } from "@repo/cloud-ui/api-client";
import { errorMessage } from "@repo/cloud-ui/api-error";
import type { AccessToken, CreatedAccessToken } from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { CopyButton } from "@repo/ui/copy-button";
import { EmptyState } from "@repo/ui/empty-state";
import { Input } from "@repo/ui/input";
import { Section } from "@repo/ui/section";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { Check, KeyRound, Loader2, Trash2 } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { CodeBlock } from "@/components/console/code-block";
import { FilterBar } from "@/components/console/filter-bar";
import { LoadFailure } from "@/components/console/page";
import { LABEL_CLASS, SortHeader } from "@/components/console/sort-header";
import { TypedConfirm } from "@/components/console/typed-confirm";
import { useNow } from "@/components/console/use-now";
import { useUrlState } from "@/components/console/use-url-state";
import {
  draftExpiryDays,
  EMPTY_DRAFT,
  EXPIRY_PRESET_LABEL,
  EXPIRY_PRESETS,
  type ExpiryPreset,
  formatExpiry,
  previewExpiry,
  TOKEN_SORT_KEYS,
  type TokenDraft,
  type TokenSortKey,
  type TokenStatus,
  tokenCurlLine,
  tokenEnvLine,
  tokenSortValue,
  tokenStatus,
  validateDraft,
} from "@/lib/console/access-tokens";
import { shortAge } from "@/lib/console/format";
import { matchesQuery } from "@/lib/console/search";
import {
  formatSort,
  parseSort,
  type SortState,
  sortRows,
  toggleSort,
} from "@/lib/console/sort";
import { useQuery } from "@/lib/platform-store";
import { accessTokens } from "@/lib/settings-api";
import { accessTokensQuery, SINGLE } from "@/lib/settings-queries";
import { ChoiceGroup } from "./settings-frame";

/** Lists longer than this get search and facets. */
const FILTER_THRESHOLD = 8;
const DEFAULT_SORT: SortState<TokenSortKey> = { key: "created", desc: true };
const ROW =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 md:grid-cols-[minmax(0,1fr)_4.5rem_5rem_5.5rem_6.5rem_1.75rem]";

const FIELD_LABEL = "text-xs font-medium text-muted-foreground";

function Field({
  label,
  htmlFor,
  error,
  hint,
  reserve = false,
  children,
}: {
  label: string;
  htmlFor?: string;
  error?: string;
  hint?: string;
  /** Keeps the message line's height so live validation never shifts the form. */
  reserve?: boolean;
  children: ReactNode;
}) {
  const message = error ?? hint;
  const Label = htmlFor ? "label" : "span";
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={htmlFor} className={FIELD_LABEL}>
        {label}
      </Label>
      {children}
      {message || reserve ? (
        <p
          className={cn(
            "min-h-4 text-xs",
            error ? "text-status-critical" : "text-muted-foreground",
          )}
        >
          {message ?? ""}
        </p>
      ) : null}
    </div>
  );
}

function CreateForm({
  existing,
  onCreated,
}: {
  existing: readonly AccessToken[];
  onCreated: (created: CreatedAccessToken) => void;
}) {
  const nameId = useId();
  const daysId = useId();
  const now = useNow(60_000);
  const [draft, setDraft] = useState<TokenDraft>(EMPTY_DRAFT);
  const [touched, setTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const validation = validateDraft(
    draft,
    existing.map((token) => token.name),
  );
  const days = draftExpiryDays(draft);
  const showName = touched || draft.name !== "";
  const nameError = showName ? validation.errors.name : undefined;
  const daysError =
    draft.preset === "custom" && (touched || draft.customDays !== "")
      ? validation.errors.expiresInDays
      : undefined;

  const update = (patch: Partial<TokenDraft>) => {
    setFailure(null);
    setDraft((current) => ({ ...current, ...patch }));
  };

  const submit = async () => {
    setTouched(true);
    if (!validation.request) return;
    setPending(true);
    setFailure(null);
    try {
      const created = await accessTokens.create(validation.request);
      const current = accessTokensQuery.snapshot(SINGLE).data ?? existing;
      accessTokensQuery.prime(SINGLE, [
        created.accessToken,
        ...current.filter((entry) => entry.id !== created.accessToken.id),
      ]);
      void accessTokensQuery.load(SINGLE, true);
      setDraft(EMPTY_DRAFT);
      setTouched(false);
      onCreated(created);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <form
      noValidate
      className="flex max-w-2xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="grid gap-x-6 gap-y-2 md:grid-cols-[minmax(0,1fr)_auto]">
        <Field
          label="Name"
          reserve
          htmlFor={nameId}
          error={nameError}
          hint={validation.nameInUse ? "Name already in use" : undefined}
        >
          <Input
            id={nameId}
            value={draft.name}
            maxLength={80}
            autoComplete="off"
            spellCheck={false}
            placeholder="terraform-ci"
            aria-invalid={nameError ? true : undefined}
            onChange={(event) => update({ name: event.target.value })}
          />
        </Field>
        <Field label="Scope">
          <ChoiceGroup
            name="scope"
            label="Scope"
            value={draft.scope}
            onChange={(scope) => update({ scope })}
            options={[
              { value: "read", label: "Read" },
              { value: "write", label: "Read & write" },
            ]}
          />
        </Field>
      </div>
      <Field
        label="Expiry"
        reserve
        htmlFor={draft.preset === "custom" ? daysId : undefined}
        error={daysError}
        hint={
          days === null || Number.isFinite(days)
            ? previewExpiry(days, now)
            : undefined
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <ChoiceGroup<ExpiryPreset>
            name="expiry"
            label="Expiry"
            value={draft.preset}
            onChange={(preset) => update({ preset })}
            options={EXPIRY_PRESETS.map((preset) => ({
              value: preset,
              label: EXPIRY_PRESET_LABEL[preset],
            }))}
          />
          {draft.preset === "custom" ? (
            <span className="flex items-center gap-1.5">
              <Input
                id={daysId}
                inputMode="numeric"
                autoFocus
                value={draft.customDays}
                placeholder="180"
                aria-invalid={daysError ? true : undefined}
                onChange={(event) => update({ customDays: event.target.value })}
                className="h-8 w-20 tabular-nums"
              />
              <span className="text-xs text-muted-foreground">days</span>
            </span>
          ) : null}
        </div>
      </Field>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? <Loader2 className="animate-spin" /> : null}
          Create token
        </Button>
        {failure ? (
          <p role="alert" className="text-xs text-status-critical">
            {failure}
          </p>
        ) : null}
      </div>
    </form>
  );
}

function CreatedSecret({
  created,
  onDone,
}: {
  created: CreatedAccessToken;
  onDone: () => void;
}) {
  return (
    <div
      role="status"
      className="flex flex-col gap-4 border-l-2 border-status-good pl-4 animate-in fade-in-0 slide-in-from-top-1 duration-300"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="flex items-center gap-1.5 text-[13px] font-medium text-accent-strong">
          <Check className="size-3.5 text-status-good" />
          {created.accessToken.name}
        </span>
        <span className="text-xs text-muted-foreground">
          {created.accessToken.scope === "write" ? "Read & write" : "Read"} ·{" "}
          {created.accessToken.expiresAt
            ? `expires ${formatExpiry(created.accessToken.expiresAt, Date.now())}`
            : "no expiry"}
        </span>
        <span className="text-[11px] font-medium tracking-[0.08em] text-status-warning uppercase">
          Shown once
        </span>
      </div>
      <div className="flex min-w-0 items-center gap-2 rounded-sm bg-surface/70 py-2 pr-1.5 pl-3 dark:bg-surface/80">
        <code className="min-w-0 flex-1 truncate font-mono text-[13px] text-accent-strong select-all">
          {created.token}
        </code>
        <CopyButton value={created.token} label="Copy token" />
      </div>
      <CodeBlock
        label="Terraform provider"
        language="shell"
        prompt="$"
        code={tokenEnvLine(API_BASE_URL, created.token)}
        copyLabel="Copy env line"
      />
      <CodeBlock
        label="HTTP"
        language="shell"
        prompt="$"
        code={tokenCurlLine(API_BASE_URL, created.token)}
        copyLabel="Copy curl"
      />
      <div>
        <Button variant="outline" size="sm" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

const STATUS_TEXT: Record<TokenStatus, string> = {
  active: "text-muted-foreground",
  expiring: "text-status-warning",
  expired: "text-status-critical",
};

function ScopeTag({ scope }: { scope: AccessToken["scope"] }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 w-fit items-center rounded-sm px-1.5 text-[11px] font-medium",
        scope === "write"
          ? "bg-accent/30 text-accent-strong dark:bg-accent/25"
          : "bg-surface text-muted-foreground dark:bg-muted/60",
      )}
    >
      {scope === "write" ? "write" : "read"}
    </span>
  );
}

function TokenRow({
  token,
  now,
  fresh,
  onRevoke,
}: {
  token: AccessToken;
  now: number;
  fresh: boolean;
  onRevoke: () => void;
}) {
  const status = tokenStatus(token, now);
  return (
    <li
      className={cn(
        ROW,
        "-mx-2 min-h-12 px-2 py-2 transition-colors hover:bg-surface/50",
        fresh && "bg-status-good/6",
        status === "expired" && "opacity-70",
      )}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-[13px] font-medium text-accent-strong">
          {token.name}
        </span>
        <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="font-mono">{token.prefix}…</span>
          <span className="md:hidden">
            <ScopeTag scope={token.scope} />
          </span>
          <span
            className={cn(
              "truncate tabular-nums md:hidden",
              STATUS_TEXT[status],
            )}
          >
            {status === "expired"
              ? "Expired"
              : token.lastUsedAt
                ? `used ${shortAge(token.lastUsedAt, now)}`
                : "never used"}
          </span>
        </span>
      </div>
      <span className="hidden md:block">
        <ScopeTag scope={token.scope} />
      </span>
      <span
        className="hidden text-xs tabular-nums text-muted-foreground md:block"
        title={new Date(token.createdAt).toLocaleString()}
      >
        {shortAge(token.createdAt, now)}
      </span>
      <span
        className="hidden text-xs tabular-nums text-muted-foreground md:block"
        title={
          token.lastUsedAt
            ? new Date(token.lastUsedAt).toLocaleString()
            : undefined
        }
      >
        {token.lastUsedAt ? shortAge(token.lastUsedAt, now) : "Never"}
      </span>
      <span
        className={cn(
          "hidden text-xs tabular-nums md:block",
          STATUS_TEXT[status],
        )}
        title={
          token.expiresAt
            ? new Date(token.expiresAt).toLocaleString()
            : undefined
        }
      >
        {formatExpiry(token.expiresAt, now)}
      </span>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`Revoke ${token.name}`}
        title="Revoke"
        onClick={onRevoke}
        className="justify-self-end text-muted-foreground hover:text-destructive"
      >
        <Trash2 />
      </Button>
    </li>
  );
}

function RevokeDialog({
  token,
  onClose,
}: {
  token: AccessToken | null;
  onClose: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const now = useNow();

  const revoke = async () => {
    if (!token) return;
    setPending(true);
    setFailure(null);
    try {
      await accessTokens.revoke(token.id);
      const current = accessTokensQuery.snapshot(SINGLE).data ?? [];
      accessTokensQuery.prime(
        SINGLE,
        current.filter((entry) => entry.id !== token.id),
      );
      onClose();
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <TypedConfirm
      key={token?.id}
      open={token !== null}
      onOpenChange={(open) => {
        if (!open) {
          setFailure(null);
          onClose();
        }
      }}
      title="Revoke token"
      keyword={token?.name ?? ""}
      actionLabel={pending ? "Revoking" : "Revoke"}
      pending={pending}
      error={failure}
      onConfirm={() => void revoke()}
    >
      {token ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
          <dt className="text-muted-foreground">Prefix</dt>
          <dd className="font-mono text-accent-strong">{token.prefix}…</dd>
          <dt className="text-muted-foreground">Scope</dt>
          <dd className="text-accent-strong">{token.scope}</dd>
          <dt className="text-muted-foreground">Last used</dt>
          <dd className="text-accent-strong">
            {token.lastUsedAt ? shortAge(token.lastUsedAt, now) : "Never"}
          </dd>
        </dl>
      ) : null}
    </TypedConfirm>
  );
}

function TokenListSkeleton() {
  return (
    <ul className="flex flex-col divide-y divide-border/60">
      {[60, 45, 70].map((width) => (
        <li key={width} className="flex h-12 items-center gap-4">
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-3" style={{ width: `${width / 2}%` }} />
            <Skeleton className="h-2.5 w-20" />
          </div>
          <Skeleton className="hidden h-3 w-40 md:block" />
        </li>
      ))}
    </ul>
  );
}

const STATUS_OPTIONS: { value: TokenStatus; label: string }[] = [
  { value: "active", label: "Active" },
  { value: "expiring", label: "Expiring" },
  { value: "expired", label: "Expired" },
];

function TokenList({
  tokens,
  freshId,
}: {
  tokens: AccessToken[];
  freshId: string | null;
}) {
  const url = useUrlState();
  const now = useNow();
  const [revoking, setRevoking] = useState<AccessToken | null>(null);
  const sort = parseSort(url.get("sort"), TOKEN_SORT_KEYS, DEFAULT_SORT);
  const query = url.get("q");
  const scopes = url.getAll("scope");
  const statuses = url.getAll("status");
  const filterable = tokens.length > FILTER_THRESHOLD;

  const filtered = filterable
    ? tokens.filter(
        (token) =>
          matchesQuery(query, [token.name, token.prefix]) &&
          (scopes.length === 0 || scopes.includes(token.scope)) &&
          (statuses.length === 0 || statuses.includes(tokenStatus(token, now))),
      )
    : tokens;
  const rows = sortRows(filtered, sort, tokenSortValue);
  const onSort = (key: TokenSortKey) => {
    const next = toggleSort(sort, key, ["created", "used", "expires"]);
    url.set({
      sort:
        next.key === DEFAULT_SORT.key && next.desc === DEFAULT_SORT.desc
          ? null
          : formatSort(next),
    });
  };

  return (
    <Section
      title="Tokens"
      count={
        filtered.length === tokens.length
          ? tokens.length
          : `${filtered.length}/${tokens.length}`
      }
    >
      {filterable ? (
        <FilterBar
          primary
          query={query}
          onQueryChange={(value) => url.set({ q: value })}
          placeholder="Search tokens"
          facets={[
            {
              key: "scope",
              label: "Scope",
              selected: scopes,
              onChange: (value) => url.set({ scope: value }),
              options: [
                { value: "read", label: "read" },
                { value: "write", label: "write" },
              ],
            },
            {
              key: "status",
              label: "Status",
              selected: statuses,
              onChange: (value) => url.set({ status: value }),
              options: STATUS_OPTIONS,
            },
          ]}
        />
      ) : null}
      {tokens.length === 0 ? (
        <EmptyState compact icon={<KeyRound />} label="No tokens" />
      ) : rows.length === 0 ? (
        <EmptyState compact label="No matches" />
      ) : (
        <div className="flex flex-col">
          <div className={cn(ROW, "hidden h-8 border-b md:grid")}>
            <SortHeader column="name" sort={sort} onSort={onSort}>
              Name
            </SortHeader>
            <span className={LABEL_CLASS}>Scope</span>
            <SortHeader column="created" sort={sort} onSort={onSort}>
              Created
            </SortHeader>
            <SortHeader column="used" sort={sort} onSort={onSort}>
              Last used
            </SortHeader>
            <SortHeader column="expires" sort={sort} onSort={onSort}>
              Expires
            </SortHeader>
            <span />
          </div>
          <ul className="flex flex-col divide-y divide-border/60">
            {rows.map((token) => (
              <TokenRow
                key={token.id}
                token={token}
                now={now}
                fresh={token.id === freshId}
                onRevoke={() => setRevoking(token)}
              />
            ))}
          </ul>
        </div>
      )}
      <RevokeDialog token={revoking} onClose={() => setRevoking(null)} />
    </Section>
  );
}

export function TokensSettings() {
  const tokens = useQuery(accessTokensQuery, SINGLE);
  const [created, setCreated] = useState<CreatedAccessToken | null>(null);

  if (!tokens.data && tokens.error) {
    return (
      <LoadFailure
        error={tokens.error}
        unreachable={tokens.unreachable}
        onRetry={() => void tokens.reload()}
      />
    );
  }

  return (
    <>
      <Section title={created ? "Token created" : "New token"}>
        {created ? (
          <CreatedSecret created={created} onDone={() => setCreated(null)} />
        ) : (
          <CreateForm existing={tokens.data ?? []} onCreated={setCreated} />
        )}
      </Section>
      {tokens.data ? (
        <TokenList
          tokens={tokens.data}
          freshId={created?.accessToken.id ?? null}
        />
      ) : (
        <Section title="Tokens">
          <TokenListSkeleton />
        </Section>
      )}
    </>
  );
}
