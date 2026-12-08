"use client";

import { parseResourceId, parseSettingValue } from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { Check, Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import { SuggestInput } from "@/components/console/suggest-input";
import { INPUT } from "@/components/create/controls";
import { frameworkOf, ResourceMark, ServiceMark } from "@/components/marks";
import { useReferenceCatalog } from "@/components/resource/use-catalog";
import {
  applySuggestion,
  type EnvRow,
  envRowIssues,
  isBlankRow,
  isDotenvPaste,
  mergeDotenvPaste,
  type VaultSecretRef,
  vaultSuggestions,
} from "@/lib/console/env-rows";
import { completeVaultReference } from "@/lib/console/reference-complete";
import { resolveReferences } from "@/lib/console/settings-model";
import { ALL, estateQuery, secretsQuery } from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";

let sequence = 0;
export function newEnvKey(): string {
  sequence += 1;
  return `env-${sequence}`;
}

export function blankEnvRow(): EnvRow {
  return { key: newEnvKey(), name: "", raw: "" };
}

interface PasteReport {
  added: number;
  updated: number;
  invalid: string[];
  skipped: number[];
}

/** The group's vault secrets, each with the resource that owns it when one does. */
function useGroupSecrets(group: string): VaultSecretRef[] {
  const secrets = useQuery(secretsQuery, ALL);
  return (secrets.data ?? []).flatMap((secret) => {
    if (secret.group !== group) return [];
    if (secret.type !== "Deniz.KeyVault/vaults/secrets") return [];
    const [vault, name] = parseResourceId(secret.id)?.names ?? [];
    if (vault === undefined || name === undefined) return [];
    return [{ vault, secret: name, managedBy: secret.managedBy }];
  });
}

function SuggestionMark({ managedBy }: { managedBy: string | null }) {
  const estate = useQuery(estateQuery, ALL);
  const owner = managedBy
    ? (estate.data ?? []).find((resource) => resource.id === managedBy)
    : undefined;
  return owner ? (
    <ResourceMark type={owner.type} framework={frameworkOf(owner)} size="xs" />
  ) : (
    <ServiceMark service="keyvault" size="xs" />
  );
}

/**
 * The first settings document as rows. Pasting a `.env` block into any name
 * field fills the table; values autocomplete `@vault(` against the target
 * group, each reference shows whether it resolves, and the group's secrets
 * are one click away. A create resolves only plain values and vault
 * references, so `@resource(` is never offered.
 */
export function EnvEditor({
  rows,
  onChange,
  group,
  unresolved,
}: {
  rows: EnvRow[];
  onChange: (rows: EnvRow[]) => void;
  group: string;
  /** Keys of rows whose references do not resolve, computed by the page. */
  unresolved: ReadonlySet<string>;
}) {
  const { catalog, targets } = useReferenceCatalog(group);
  const issues = envRowIssues(rows);
  const [report, setReport] = useState<PasteReport | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const filled = rows.filter((row) => !isBlankRow(row)).length;
  const suggestions = vaultSuggestions(useGroupSecrets(group), rows);

  const update = (key: string, patch: Partial<EnvRow>) =>
    onChange(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  const remove = (key: string) => {
    const next = rows.filter((row) => row.key !== key);
    onChange(next.length === 0 ? [blankEnvRow()] : next);
  };

  const add = () => {
    onChange([...rows, blankEnvRow()]);
    requestAnimationFrame(() => {
      const inputs = listRef.current?.querySelectorAll<HTMLInputElement>(
        "input[data-env-name]",
      );
      inputs?.[inputs.length - 1]?.focus();
    });
  };

  const paste = (text: string) => {
    const merged = mergeDotenvPaste(rows, text, () => newEnvKey());
    onChange(merged.rows.length === 0 ? [blankEnvRow()] : merged.rows);
    setReport({
      added: merged.added.length,
      updated: merged.updated.length,
      invalid: merged.invalid.map((entry) => entry.name),
      skipped: merged.skippedLines,
    });
  };

  return (
    <div className="flex flex-col gap-2">
      <div
        ref={listRef}
        className="flex flex-col divide-y divide-border/50 border-y border-border/50"
      >
        <div className="hidden h-7 items-center gap-2 text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase sm:grid sm:grid-cols-[minmax(0,0.9fr)_minmax(0,1.6fr)_1.75rem]">
          <span>Name</span>
          <span>Value</span>
          <span />
        </div>
        {rows.map((row) => {
          const issue = issues[row.key];
          const value = parseSettingValue(row.raw);
          const references = resolveReferences(value, group, targets);
          const broken = unresolved.has(row.key);
          return (
            <div
              key={row.key}
              className="grid grid-cols-[minmax(0,1fr)_1.75rem] items-start gap-x-2 gap-y-1.5 py-2 sm:grid-cols-[minmax(0,0.9fr)_minmax(0,1.6fr)_1.75rem]"
            >
              <div className="col-start-1 row-start-1 flex min-w-0 flex-col gap-1 sm:col-auto sm:row-auto">
                <input
                  data-env-name
                  aria-label="Name"
                  aria-invalid={issue?.name ? true : undefined}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="NAME"
                  value={row.name}
                  onChange={(event) =>
                    update(row.key, { name: event.target.value })
                  }
                  onPaste={(event) => {
                    const text = event.clipboardData.getData("text");
                    if (!isDotenvPaste(text)) return;
                    event.preventDefault();
                    paste(text);
                  }}
                  className={cn(INPUT, "h-8 font-mono text-xs")}
                />
                {issue?.name ? (
                  <p className="text-xs text-status-critical">{issue.name}</p>
                ) : null}
              </div>
              <div className="col-span-2 row-start-2 flex min-w-0 flex-col gap-1 sm:col-span-1 sm:row-auto">
                <SuggestInput
                  aria-label="Value"
                  value={row.raw}
                  onValueChange={(raw) => update(row.key, { raw })}
                  complete={(text, caret) =>
                    completeVaultReference(text, caret, catalog)
                  }
                  invalid={Boolean(issue?.value) || broken}
                  placeholder="value or @vault(…)"
                  className="h-8 px-2.5 font-mono text-xs"
                />
                {issue?.value ? (
                  <p className="text-xs text-status-critical">{issue.value}</p>
                ) : references.length > 0 ? (
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {references.map((reference) => (
                      <span
                        key={reference.label}
                        className={cn(
                          "inline-flex items-center gap-1 font-mono text-[11px]",
                          reference.targetId
                            ? "text-status-good"
                            : "text-status-critical",
                        )}
                      >
                        {reference.targetId ? (
                          <Check aria-hidden className="size-3" />
                        ) : (
                          <X aria-hidden className="size-3" />
                        )}
                        {reference.label}
                      </span>
                    ))}
                  </p>
                ) : null}
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Remove ${row.name || "row"}`}
                className="col-start-2 row-start-1 mt-0.5 text-muted-foreground sm:col-auto sm:row-auto"
                onClick={() => remove(row.key)}
              >
                <X />
              </Button>
            </div>
          );
        })}
      </div>
      {suggestions.length > 0 ? (
        <ul
          aria-label="Secrets in this group"
          className="flex flex-wrap gap-1.5"
        >
          {suggestions.slice(0, 12).map((suggestion) => (
            <li key={suggestion.raw}>
              <button
                type="button"
                title={suggestion.raw}
                onClick={() =>
                  onChange(applySuggestion(rows, suggestion, newEnvKey()))
                }
                className="inline-flex h-7 items-center gap-1.5 rounded-md bg-surface/70 px-2 font-mono text-[11px] text-accent-strong transition-colors hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none dark:bg-surface"
              >
                <Plus aria-hidden className="size-3 text-muted-foreground" />
                <SuggestionMark managedBy={suggestion.managedBy} />
                {suggestion.name}
                <span className="text-muted-foreground">
                  {suggestion.vault}/{suggestion.secret}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2 text-muted-foreground"
          onClick={add}
        >
          <Plus />
          Add
        </Button>
        <span className="text-xs tabular-nums text-muted-foreground">
          {filled} {filled === 1 ? "variable" : "variables"}
        </span>
        {report ? (
          <span
            role="status"
            className="text-xs text-muted-foreground animate-in fade-in-0 duration-300 motion-reduce:animate-none"
          >
            <span className="text-status-good">+{report.added}</span>
            {report.updated > 0 ? (
              <span className="ml-2 text-status-info">~{report.updated}</span>
            ) : null}
            {report.invalid.length > 0 ? (
              <span className="ml-2 text-status-critical">
                invalid {report.invalid.join(", ")}
              </span>
            ) : null}
            {report.skipped.length > 0 ? (
              <span className="ml-2 text-status-warning">
                skipped line {report.skipped.join(", ")}
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
    </div>
  );
}
