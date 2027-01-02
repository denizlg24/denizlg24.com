"use client";

import {
  createHostWorkspaceInputSchema,
  type HostWorkspaceCreated,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Input } from "@repo/ui/input";
import { useAction } from "@repo/vivado-ui/marks";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import { hostJobs } from "@/lib/host-jobs";
import { invalidateJobs } from "@/lib/queries";

/** Names a workspace and, if it starts from a repository, where that is. */
export function WorkspaceCreate({
  initialId = "",
  taken,
  onCreated,
  onCancel,
}: {
  initialId?: string;
  taken: readonly string[];
  onCreated: (created: HostWorkspaceCreated) => void;
  onCancel: () => void;
}) {
  const [id, setId] = useState(initialId);
  const [repository, setRepository] = useState("");
  const { pending, run } = useAction();
  const parsed = createHostWorkspaceInputSchema.safeParse({
    id,
    repository: repository.trim() || undefined,
  });
  const issue = (field: string) =>
    parsed.error?.issues.find((each) => each.path[0] === field)?.message;
  const idIssue =
    id === "" ? null : taken.includes(id) ? "Exists" : issue("id");
  const repositoryIssue = issue("repository");
  const ready = parsed.success && !idIssue;

  const create = () => {
    if (!parsed.success || !ready || pending) return;
    void run(async () => {
      const created = await hostJobs.createWorkspace(parsed.data);
      invalidateJobs();
      onCreated(created);
    });
  };

  return (
    <div
      className="flex flex-col gap-2 border-l-2 border-border py-1 pl-3"
      onKeyDown={(event) => {
        if (event.key === "Escape") onCancel();
        if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
          event.preventDefault();
          create();
        }
      }}
    >
      <div className="grid gap-2 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto]">
        <div className="flex flex-col gap-1">
          <Input
            autoFocus={initialId === ""}
            value={id}
            aria-label="Workspace name"
            aria-invalid={idIssue ? true : undefined}
            placeholder="Name"
            spellCheck={false}
            autoCapitalize="off"
            onChange={(event) => setId(event.target.value)}
            className="font-mono text-accent-strong md:text-[13px]"
          />
          {idIssue ? (
            <p role="alert" className="text-xs text-status-critical">
              {idIssue}
            </p>
          ) : null}
        </div>
        <div className="flex flex-col gap-1">
          <Input
            autoFocus={initialId !== ""}
            value={repository}
            type="url"
            aria-label="Repository to clone"
            aria-invalid={repositoryIssue ? true : undefined}
            placeholder="https://… to clone"
            spellCheck={false}
            autoCapitalize="off"
            onChange={(event) => setRepository(event.target.value)}
            className="font-mono text-accent-strong md:text-[13px]"
          />
          {repositoryIssue ? (
            <p role="alert" className="text-xs text-status-critical">
              {repositoryIssue}
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            disabled={!ready || pending}
            onClick={create}
          >
            {pending ? <Loader2 className="animate-spin" /> : null}
            Create
          </Button>
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
    </div>
  );
}
