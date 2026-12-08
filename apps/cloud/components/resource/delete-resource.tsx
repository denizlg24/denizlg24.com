"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import {
  formatResourceId,
  parentResourceType,
  parseResourceId,
  type WhatIfChange,
} from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@repo/ui/dropdown-menu";
import { Loader2, MoreHorizontal, Trash2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { KindIcon } from "@/components/console/glyphs";
import { LockLine } from "@/components/console/lock-line";
import { TypedConfirm } from "@/components/console/typed-confirm";
import {
  blockingLocks,
  isDeletable,
  retentionDays,
} from "@/lib/console/delete-model";
import { kindOf } from "@/lib/console/kinds";
import { groupHref, resourceHref } from "@/lib/console/routes";
import { platform } from "@/lib/platform";
import {
  deletedResourcesQuery,
  groupLocksQuery,
  resourceQuery,
} from "@/lib/platform-queries";
import { useQuery } from "@/lib/platform-store";
import { refreshAfterWrite, useResourceEdit } from "./edit-context";
import { useResourceReferences } from "./references";

const USED_BY_SHOWN = 5;

type DeletePlan =
  | { status: "planning" }
  | { status: "ready"; change: WhatIfChange | null }
  | { status: "error"; message: string };

/** The provider's verdict on a delete; the vault route has no what-if. */
function useDeletePlan(id: string, open: boolean, nonce: number): DeletePlan {
  const [state, setState] = useState<DeletePlan>({ status: "planning" });
  const parsed = parseResourceId(id);
  const group = parsed?.group ?? null;
  const local = parsed?.type === "Deniz.KeyVault/vaults/secrets";
  useEffect(() => {
    if (!open || group === null) return;
    if (local) {
      setState({ status: "ready", change: null });
      return;
    }
    let live = true;
    setState({ status: "planning" });
    void platform.writes
      .whatIf(group, { resources: [{ id, operation: "delete" }] })
      .then((result) => {
        if (live)
          setState({ status: "ready", change: result.changes[0] ?? null });
      })
      .catch((error: unknown) => {
        if (live) setState({ status: "error", message: errorMessage(error) });
      });
    return () => {
      live = false;
    };
  }, [id, group, open, local, nonce]);
  return state;
}

function parentVaultId(id: string): string | null {
  const parsed = parseResourceId(id);
  if (!parsed) return null;
  const parent = parentResourceType(parsed.type);
  return parent
    ? formatResourceId({
        group: parsed.group,
        type: parent,
        names: parsed.names.slice(0, -1),
      })
    : null;
}

export function DeleteDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { resource, etag, track } = useResourceEdit();
  const [nonce, setNonce] = useState(0);
  const [pending, setPending] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const plan = useDeletePlan(resource.id, open, nonce);
  const locks = useQuery(groupLocksQuery, open ? resource.group : null);
  const { usedBy } = useResourceReferences(resource.id);
  const isSecret = resource.type === "Deniz.KeyVault/vaults/secrets";
  const vault = useQuery(
    resourceQuery,
    open && isSecret ? parentVaultId(resource.id) : null,
  );
  const vaultData = vault.data?.data;
  const vaultRetention =
    vaultData?.type === "Deniz.KeyVault/vaults"
      ? vaultData.properties.softDeleteRetentionDays
      : null;
  const retention = retentionDays(resource.type, vaultRetention);
  const blocking = blockingLocks(locks.data ?? [], resource.id);
  const change = plan.status === "ready" ? plan.change : null;
  const lockRefusal = change?.blockedBy?.code === "RESOURCE_LOCKED";
  const otherRefusal =
    change?.blockedBy && !lockRefusal ? change.blockedBy : null;
  const blocked =
    plan.status !== "ready" || blocking.length > 0 || otherRefusal !== null;
  const sources = [...new Set(usedBy.map((reference) => reference.from))];

  const unlock = async (scope: string, level: "CanNotDelete" | "ReadOnly") => {
    setUnlocking(true);
    setFailure(null);
    try {
      await platform.locks.delete(scope, level);
      await groupLocksQuery.load(resource.group, true);
      setNonce((value) => value + 1);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setUnlocking(false);
    }
  };

  const confirm = async () => {
    setPending(true);
    setFailure(null);
    try {
      const result = await platform.writes.delete(
        resource.id,
        { ifMatch: etag ?? undefined },
        change?.confirmationRequired ? resource.name : undefined,
      );
      onOpenChange(false);
      deletedResourcesQuery.invalidate(resource.group);
      if (result.kind === "accepted") track(result.operation);
      else refreshAfterWrite(resource.id);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <TypedConfirm
      open={open}
      onOpenChange={onOpenChange}
      title={`Delete ${resource.name}`}
      keyword={resource.name}
      actionLabel="Delete"
      blocked={blocked}
      pending={pending}
      error={failure}
      onConfirm={() => void confirm()}
    >
      <p className="text-foreground">
        {retention === null ? (
          "Deleted outright"
        ) : (
          <>
            Recoverable for{" "}
            <span className="tabular-nums text-accent-strong">
              {retention} days
            </span>
          </>
        )}
        {change?.execution === "async" ? (
          <span className="text-muted-foreground"> · runs as an operation</span>
        ) : null}
      </p>

      <div className="flex flex-col gap-1.5">
        <p className="text-muted-foreground">
          Used by{" "}
          <span className="tabular-nums text-accent-strong">
            {sources.length}
          </span>
        </p>
        {sources.length > 0 ? (
          <ul className="flex flex-col gap-1 pl-3">
            {sources.slice(0, USED_BY_SHOWN).map((source) => {
              const parsed = parseResourceId(source);
              const href = resourceHref(source);
              return (
                <li key={source} className="flex items-center gap-2 text-xs">
                  {parsed ? (
                    <KindIcon
                      kind={kindOf(parsed.type)}
                      className="text-muted-foreground"
                    />
                  ) : null}
                  {href ? (
                    <Link
                      href={href}
                      className="truncate font-medium text-accent-strong hover:underline"
                    >
                      {parsed?.names.join("/") ?? source}
                    </Link>
                  ) : (
                    source
                  )}
                  {parsed && parsed.group !== resource.group ? (
                    <span className="font-mono text-muted-foreground">
                      {parsed.group}
                    </span>
                  ) : null}
                </li>
              );
            })}
            {sources.length > USED_BY_SHOWN ? (
              <li className="text-xs text-muted-foreground">
                +{sources.length - USED_BY_SHOWN} more
              </li>
            ) : null}
          </ul>
        ) : null}
      </div>

      {blocking.length > 0 ? (
        <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
          {blocking.map((lock) => (
            <LockLine
              key={lock.id}
              lock={lock}
              pending={unlocking}
              onUnlock={
                lock.scope === resource.id
                  ? () => void unlock(lock.scope, lock.level)
                  : undefined
              }
              action={
                lock.scope === resource.id ? undefined : (
                  <Button variant="ghost" size="sm" asChild>
                    <Link href={`${groupHref(resource.group)}/settings`}>
                      Group settings
                    </Link>
                  </Button>
                )
              }
            />
          ))}
        </div>
      ) : null}

      {plan.status === "planning" ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 aria-hidden className="size-3 animate-spin" />
          What-if
        </p>
      ) : plan.status === "error" ? (
        <p className="text-xs text-status-critical">{plan.message}</p>
      ) : otherRefusal ? (
        <p className="text-xs break-words text-status-critical">
          <span className="font-mono">{otherRefusal.code}</span>{" "}
          {otherRefusal.message}
        </p>
      ) : null}
    </TypedConfirm>
  );
}

/** The resource header's overflow: the destructive actions, behind a confirm. */
export function ResourceMenu() {
  const { resource, writer } = useResourceEdit();
  const [open, setOpen] = useState(false);
  if (!writer || !isDeletable(resource.type)) return null;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="More"
            className="mt-1.5 text-muted-foreground"
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => setOpen(true)}
          >
            <Trash2 />
            Delete…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <DeleteDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
