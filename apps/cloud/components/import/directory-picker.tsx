"use client";

import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import { ChevronRight, CornerLeftUp, Folder, FolderOpen } from "lucide-react";
import { useState } from "react";
import { INPUT } from "@/components/create/controls";
import { FrameworkMark, frameworkLabel } from "@/components/marks";
import {
  directoryTrail,
  normalizeDirectory,
  parentDirectory,
} from "@/lib/console/import-model";
import { useQuery } from "@/lib/platform-store";
import {
  detectKey,
  githubDetectQuery,
  githubTreeQuery,
  treeKey,
} from "@/lib/product-queries";
import type { DetectBuildResponse } from "@/lib/product-schemas";

interface Repo {
  owner: string;
  repo: string;
  branch: string;
}

/** A monorepo app with the framework its own directory detects as. */
function WorkspaceRow({
  repo,
  path,
  name,
  selected,
  onSelect,
}: {
  repo: Repo;
  path: string;
  name: string;
  selected: boolean;
  onSelect: () => void;
}) {
  const detect = useQuery(
    githubDetectQuery,
    detectKey(repo.owner, repo.repo, repo.branch, path, null),
  );
  const framework = detect.data?.resolved.framework ?? null;
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        className={cn(
          "-mx-2 flex h-9 w-[calc(100%+1rem)] items-center gap-3 px-2 text-left transition-colors hover:bg-surface/60 focus-visible:bg-surface/70 focus-visible:outline-none",
          selected && "bg-surface/80 dark:bg-surface",
        )}
      >
        {detect.loading ? (
          <Skeleton className="size-4 rounded-sm" />
        ) : (
          <FrameworkMark
            framework={framework}
            size="md"
            className="text-accent-strong"
          />
        )}
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-accent-strong">
          {path === "" ? "./" : path}
        </span>
        <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">
          {name}
        </span>
        <span className="w-24 shrink-0 truncate text-right text-xs text-muted-foreground">
          {detect.loading ? "" : frameworkLabel(framework)}
        </span>
      </button>
    </li>
  );
}

function Browser({
  repo,
  start,
  onSelect,
}: {
  repo: Repo;
  start: string;
  onSelect: (path: string) => void;
}) {
  const [path, setPath] = useState(start);
  const tree = useQuery(
    githubTreeQuery,
    treeKey(repo.owner, repo.repo, repo.branch, path),
  );
  const dirs = (tree.data ?? []).filter((entry) => entry.type === "dir");
  return (
    <div className="flex flex-col gap-2">
      <div className="flex min-h-7 flex-wrap items-center gap-1 font-mono text-xs">
        {directoryTrail(path).map((segment, index) => (
          <span key={segment || "/"} className="flex items-center gap-1">
            {index > 0 ? (
              <ChevronRight aria-hidden className="size-3 text-border" />
            ) : null}
            <button
              type="button"
              onClick={() => setPath(segment)}
              className={cn(
                "rounded-sm px-1 transition-colors hover:text-accent-strong",
                segment === path
                  ? "text-accent-strong"
                  : "text-muted-foreground",
              )}
            >
              {segment === "" ? repo.repo : segment.split("/").at(-1)}
            </button>
          </span>
        ))}
        <Button
          size="xs"
          variant="outline"
          className="ml-auto"
          onClick={() => onSelect(path)}
        >
          Use {path === "" ? "root" : path.split("/").at(-1)}
        </Button>
      </div>
      <ul className="flex max-h-64 flex-col overflow-y-auto">
        {path !== "" ? (
          <li>
            <button
              type="button"
              onClick={() => setPath(parentDirectory(path))}
              aria-label="Go to parent directory"
              className="-mx-2 flex h-8 w-[calc(100%+1rem)] items-center gap-2.5 px-2 text-left text-xs text-muted-foreground hover:bg-surface/60"
            >
              <CornerLeftUp aria-hidden className="size-3.5" />
              ..
            </button>
          </li>
        ) : null}
        {tree.loading ? (
          [60, 40, 52].map((width) => (
            <li key={width} className="flex h-8 items-center gap-2.5">
              <Skeleton className="size-3.5 rounded-sm" />
              <Skeleton className="h-3" style={{ width: `${width}%` }} />
            </li>
          ))
        ) : tree.error ? (
          <li className="py-2 text-xs text-status-critical">{tree.error}</li>
        ) : dirs.length === 0 ? (
          <li className="py-2 text-xs text-muted-foreground">—</li>
        ) : (
          dirs.map((entry) => (
            <li key={entry.path}>
              <button
                type="button"
                onClick={() => setPath(normalizeDirectory(entry.path))}
                onDoubleClick={() => onSelect(normalizeDirectory(entry.path))}
                className="-mx-2 flex h-8 w-[calc(100%+1rem)] items-center gap-2.5 px-2 text-left font-mono text-xs text-accent-strong hover:bg-surface/60"
              >
                <Folder
                  aria-hidden
                  className="size-3.5 text-muted-foreground"
                  strokeWidth={1.75}
                />
                {entry.name}
              </button>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}

/**
 * The root directory: a field showing the current choice, opening in place
 * to the repository's workspaces (each with its detected framework) and a
 * directory browser over the tree.
 */
export function DirectoryPicker({
  repo,
  value,
  onChange,
  detect,
}: {
  repo: Repo;
  value: string;
  onChange: (path: string) => void;
  detect: DetectBuildResponse | undefined;
}) {
  const [open, setOpen] = useState(false);
  const workspaces = detect?.workspace.workspaces ?? [];
  const [mode, setMode] = useState<"workspaces" | "browse" | null>(null);
  const activeMode =
    workspaces.length === 0 ? "browse" : (mode ?? "workspaces");
  const choose = (path: string) => {
    onChange(normalizeDirectory(path));
    setOpen(false);
  };

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className={cn(INPUT, "flex items-center gap-2 text-left")}
      >
        <FolderOpen
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground"
          strokeWidth={1.75}
        />
        <span className="min-w-0 flex-1 truncate font-mono text-xs">
          <span className="text-muted-foreground">./</span>
          {value}
        </span>
        {workspaces.length > 0 ? (
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {workspaces.length} workspaces
          </span>
        ) : null}
        <span className="shrink-0 text-xs text-muted-foreground">
          {open ? "Close" : "Edit"}
        </span>
      </button>
      {open ? (
        <div className="flex flex-col gap-2 border-l-2 border-border pl-3 animate-in fade-in-0 slide-in-from-top-1 duration-200 motion-reduce:animate-none">
          {workspaces.length > 0 ? (
            <div className="flex items-center gap-1">
              {(["workspaces", "browse"] as const).map((each) => (
                <button
                  key={each}
                  type="button"
                  aria-pressed={activeMode === each}
                  onClick={() => setMode(each)}
                  className={cn(
                    "rounded-md px-2 py-1 text-xs capitalize transition-colors",
                    activeMode === each
                      ? "bg-surface text-accent-strong dark:bg-muted"
                      : "text-muted-foreground hover:text-accent-strong",
                  )}
                >
                  {each}
                </button>
              ))}
            </div>
          ) : null}
          {activeMode === "workspaces" ? (
            <ul className="flex max-h-72 flex-col overflow-y-auto">
              <WorkspaceRow
                repo={repo}
                path=""
                name="root"
                selected={value === ""}
                onSelect={() => choose("")}
              />
              {workspaces.map((workspace) => (
                <WorkspaceRow
                  key={workspace.path}
                  repo={repo}
                  path={normalizeDirectory(workspace.path)}
                  name={workspace.name}
                  selected={normalizeDirectory(workspace.path) === value}
                  onSelect={() => choose(workspace.path)}
                />
              ))}
            </ul>
          ) : (
            <Browser repo={repo} start={value} onSelect={choose} />
          )}
        </div>
      ) : null}
    </div>
  );
}
