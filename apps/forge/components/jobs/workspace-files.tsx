"use client";

import { formatBytes } from "@repo/cloud-ui/format";
import { EmptyLine, LoadFailure } from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import { useUrlState } from "@repo/console/use-url-state";
import {
  HOST_JOB_MAX_UPLOAD_BYTES,
  type HostFileEntry,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { SearchField } from "@repo/ui/toolbar";
import { cn } from "@repo/ui/utils";
import { ArmedButton } from "@repo/vivado-ui/armed-button";
import { basename, dirname, joinPath } from "@repo/vivado-ui/files";
import { LinesView } from "@repo/vivado-ui/lines-view";
import { textLines } from "@repo/vivado-ui/log";
import { useAction } from "@repo/vivado-ui/marks";
import { Split } from "@repo/vivado-ui/split";
import {
  CornerLeftUp,
  Download,
  File,
  Folder,
  Link2,
  Loader2,
  Trash2,
  Upload,
} from "lucide-react";
import {
  type DragEvent,
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Ago } from "@/components/marks";
import { downloadHostFile } from "@/lib/download";
import { filePath, hostJobs } from "@/lib/host-jobs";
import {
  imageType,
  pathCrumbs,
  pathIssue,
  replacedNames,
} from "@/lib/job-files";
import { directoryQuery, textFileQuery, workspacePathKey } from "@/lib/queries";
import { useQuery } from "@/lib/query";

const LIVE_DIRECTORY_MS = 4_000;
const QUIET_DIRECTORY_MS = 30_000;

/** Changes whenever the file is written. */
const stampOf = (entry: HostFileEntry | undefined) =>
  entry ? `${entry.modifiedAt} ${entry.bytes}` : null;

function PreviewSkeleton() {
  return (
    <div className="flex flex-col gap-2 p-4" aria-hidden>
      {["w-1/3", "w-1/2", "w-2/5", "w-3/5", "w-1/4"].map((width) => (
        <Skeleton key={width} className={cn("h-3", width)} />
      ))}
    </div>
  );
}

function PreviewNote({ children }: { children: string }) {
  return (
    <p role="status" className="p-4 text-[13px] text-muted-foreground">
      {children}
    </p>
  );
}

function ImagePreview({
  workspaceId,
  path,
  type,
  stamp,
}: {
  workspaceId: string;
  path: string;
  type: string;
  stamp: string | null;
}) {
  const [source, setSource] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    let href: string | null = null;
    hostJobs
      .raw(filePath(workspaceId, path), abort.signal)
      .then((response) => response.arrayBuffer())
      .then((bytes) => {
        if (abort.signal.aborted) return;
        href = URL.createObjectURL(new Blob([bytes], { type }));
        setSource(href);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (abort.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : "Request failed");
      });
    return () => {
      abort.abort();
      if (href) URL.revokeObjectURL(href);
    };
  }, [workspaceId, path, type, stamp]);
  if (!source) {
    return error ? (
      <p role="alert" className="p-4 text-[13px] text-status-critical">
        {error}
      </p>
    ) : (
      <PreviewSkeleton />
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto p-4">
      <img
        src={source}
        alt={basename(path)}
        onError={() => {
          setSource(null);
          setError("Not an image");
        }}
        className="max-w-full"
      />
    </div>
  );
}

function TextPreview({
  workspaceId,
  path,
  stamp,
  live,
}: {
  workspaceId: string;
  path: string;
  stamp: string | null;
  live: boolean;
}) {
  const key = workspacePathKey(workspaceId, path);
  const text = useQuery(textFileQuery, key);
  const [query, setQuery] = useState("");
  const [follow, setFollow] = useState(live);
  const seen = useRef(stamp);
  const { reload } = text;
  useEffect(() => {
    if (seen.current === stamp) return;
    seen.current = stamp;
    void reload();
  }, [stamp, reload]);

  const data = text.data?.data;
  const lines = useMemo(() => textLines(data ?? ""), [data]);
  const width = useMemo(
    () => lines.reduce((most, line) => Math.max(most, line.text.length), 0),
    [lines],
  );
  const shown = useMemo(
    () => lines.filter((line) => matchesQuery(query, [line.text])),
    [lines, query],
  );

  if (!text.data) {
    if (text.loading) return <PreviewSkeleton />;
    return text.status === 415 ? (
      <PreviewNote>Binary</PreviewNote>
    ) : (
      <div className="px-4">
        <LoadFailure error={text.error} onRetry={() => void reload()} />
      </div>
    );
  }
  if (text.data.bytes === 0) return <PreviewNote>Empty</PreviewNote>;
  return (
    <>
      <div className="flex min-h-9 shrink-0 items-center gap-2 border-b px-3">
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder="Search file"
          className="min-w-0 flex-1 sm:w-48 sm:flex-none"
        />
        <span className="hidden flex-1 sm:block" />
        <span className="text-xs tabular-nums text-muted-foreground">
          {text.data.truncated ? "last " : ""}
          {shown.length === lines.length
            ? lines.length.toLocaleString("en-US")
            : `${shown.length} of ${lines.length}`}{" "}
          {lines.length === 1 ? "line" : "lines"}
        </span>
      </div>
      <LinesView
        lines={shown}
        width={width}
        label={path}
        gutter={!text.data.truncated}
        follow={follow}
        onFollowChange={setFollow}
      />
    </>
  );
}

function OpenFile({
  workspaceId,
  path,
  entry,
  live,
  onDeleted,
}: {
  workspaceId: string;
  path: string;
  entry: HostFileEntry | undefined;
  live: boolean;
  onDeleted: () => void;
}) {
  const { pending, run } = useAction();
  const type = imageType(path);
  const stamp = stampOf(entry);
  return (
    <>
      <div className="flex min-h-10 shrink-0 items-center gap-1 border-b px-3">
        <span
          title={path}
          className="min-w-0 flex-1 truncate font-mono text-xs text-accent-strong"
        >
          {basename(path)}
        </span>
        {entry ? (
          <span className="shrink-0 pr-1 text-xs tabular-nums text-muted-foreground">
            {entry.bytes === null ? null : `${formatBytes(entry.bytes)} · `}
            <Ago value={entry.modifiedAt} />
          </span>
        ) : null}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Download ${basename(path)}`}
          title="Download"
          disabled={pending}
          onClick={() =>
            void run(() =>
              downloadHostFile(
                filePath(workspaceId, path, true),
                basename(path),
                entry?.bytes ?? null,
              ),
            )
          }
        >
          {pending ? <Loader2 className="animate-spin" /> : <Download />}
        </Button>
        <ArmedButton
          compact
          label={`Delete ${basename(path)}`}
          armedLabel="Delete"
          icon={<Trash2 />}
          onConfirm={async () => {
            await hostJobs.removeFile(workspaceId, path);
            onDeleted();
          }}
        />
      </div>
      {type ? (
        <ImagePreview
          workspaceId={workspaceId}
          path={path}
          type={type}
          stamp={stamp}
        />
      ) : (
        <TextPreview
          workspaceId={workspaceId}
          path={path}
          stamp={stamp}
          live={live}
        />
      )}
    </>
  );
}

const ENTRY =
  "flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50";

const ENTRY_ICON = {
  directory: Folder,
  file: File,
  link: Link2,
  other: File,
} as const;

/** One directory at a time; it and the open file live in the URL. */
export function WorkspaceFiles({
  workspaceId,
  live,
}: {
  workspaceId: string;
  /** A job is running here, so files change under the page. */
  live: boolean;
}) {
  const url = useUrlState();
  const open = url.get("file") || null;
  const directory = open ? dirname(open) : url.get("path");
  const key = workspacePathKey(workspaceId, directory);
  const listing = useQuery(directoryQuery, key, {
    intervalMs: live ? LIVE_DIRECTORY_MS : QUIET_DIRECTORY_MS,
  });
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<string | null>(null);
  const [replacing, setReplacing] = useState<{
    files: File[];
    directory: string;
    names: string[];
  } | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const { pending, run } = useAction();

  const entries = listing.data?.entries ?? [];
  const shown = entries.filter((entry) => matchesQuery(query, [entry.name]));
  const crumbs = pathCrumbs(directory);

  const go = (path: string) => {
    setQuery("");
    setReplacing(null);
    url.set({ path, file: null }, true);
  };

  const send = async (files: readonly File[], into: string) => {
    setReplacing(null);
    try {
      for (const file of files) {
        const path = joinPath(into, file.name);
        const issue =
          file.size > HOST_JOB_MAX_UPLOAD_BYTES
            ? "over 100 MB"
            : pathIssue(path);
        if (issue) throw new Error(`${file.name}: ${issue}`);
        await hostJobs.upload(workspaceId, path, file);
        textFileQuery.invalidate(workspacePathKey(workspaceId, path));
      }
    } finally {
      directoryQuery.invalidate(workspacePathKey(workspaceId, into));
    }
  };
  const upload = (list: FileList | null, into: string) => {
    const files = [...(list ?? [])];
    if (files.length === 0 || pending) return;
    void run(async () => {
      const present =
        into === directory
          ? entries
          : (await hostJobs.directory(workspaceId, into)).entries;
      const names = replacedNames(
        files.map((file) => file.name),
        present,
      );
      if (names.length > 0) setReplacing({ files, directory: into, names });
      else await send(files, into);
    });
  };
  const dropOn = (into: string) => ({
    onDragOver: (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setTarget(into);
    },
    onDragLeave: () => setTarget(null),
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setTarget(null);
      upload(event.dataTransfer.files, into);
    },
  });

  const list = (
    <>
      <div className="flex min-h-10 shrink-0 items-center gap-1 border-b px-3">
        <nav
          aria-label="Directory"
          className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 py-1 font-mono text-xs text-muted-foreground"
        >
          <button
            type="button"
            onClick={() => go("")}
            aria-current={directory === "" ? "location" : undefined}
            className="rounded-sm hover:text-accent-strong focus-visible:text-accent-strong focus-visible:underline focus-visible:outline-none aria-[current]:text-accent-strong"
          >
            {workspaceId}
          </button>
          {crumbs.map((crumb) => (
            <Fragment key={crumb.path}>
              <span aria-hidden className="text-border">
                /
              </span>
              <button
                type="button"
                onClick={() => go(crumb.path)}
                aria-current={crumb.path === directory ? "location" : undefined}
                className="max-w-full truncate rounded-sm hover:text-accent-strong focus-visible:text-accent-strong focus-visible:underline focus-visible:outline-none aria-[current]:text-accent-strong"
              >
                {crumb.name}
              </button>
            </Fragment>
          ))}
        </nav>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Upload to ${directory || "the workspace"}`}
          title="Upload"
          disabled={pending}
          onClick={() => picker.current?.click()}
        >
          {pending ? <Loader2 className="animate-spin" /> : <Upload />}
        </Button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            upload(event.target.files, directory);
            event.target.value = "";
          }}
        />
      </div>
      {replacing ? (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-1 border-b px-3 py-1.5 text-xs text-accent-strong"
        >
          <span
            title={replacing.names.join("\n")}
            className="min-w-0 flex-1 truncate"
          >
            {replacing.names.length === 1
              ? `${replacing.names[0]} exists`
              : `${replacing.names.length} files exist`}
          </span>
          <Button
            variant="destructive"
            size="sm"
            onClick={() =>
              void run(() => send(replacing.files, replacing.directory))
            }
          >
            Replace
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setReplacing(null)}>
            Cancel
          </Button>
        </div>
      ) : null}
      {entries.length > 12 ? (
        <div className="flex shrink-0 items-center border-b px-3 py-1.5">
          <SearchField
            value={query}
            onChange={setQuery}
            placeholder={`${entries.length} entries`}
            className="min-w-0 flex-1"
          />
        </div>
      ) : null}
      <div
        className={cn(
          "min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 py-1 transition-colors",
          target === directory && "bg-surface/70",
        )}
        {...dropOn(directory)}
      >
        {directory ? (
          <button
            type="button"
            onClick={() => go(dirname(directory))}
            className={cn(ENTRY, "text-muted-foreground hover:bg-surface/60")}
            aria-label="Parent directory"
          >
            <CornerLeftUp className="size-3.5" />
            ..
          </button>
        ) : null}
        {!listing.data ? (
          listing.loading ? (
            <div className="flex flex-col gap-3 p-2" aria-hidden>
              {["w-1/2", "w-2/3", "w-2/5", "w-3/5"].map((width) => (
                <Skeleton key={width} className={cn("h-3", width)} />
              ))}
            </div>
          ) : (
            <div className="px-2">
              <LoadFailure
                error={listing.error}
                onRetry={() => void listing.reload()}
              />
            </div>
          )
        ) : shown.length === 0 ? (
          <div className="px-2 pt-2">
            <EmptyLine label={entries.length === 0 ? "Empty" : "No matches"} />
          </div>
        ) : (
          shown.map((entry) => {
            const path = joinPath(directory, entry.name);
            const isDirectory = entry.kind === "directory";
            const Icon = ENTRY_ICON[entry.kind];
            return (
              <button
                key={entry.name}
                type="button"
                disabled={entry.kind === "other"}
                aria-current={path === open || undefined}
                onClick={() =>
                  isDirectory
                    ? go(path)
                    : url.set({ file: path, path: directory }, true)
                }
                {...(isDirectory ? dropOn(path) : {})}
                className={cn(
                  ENTRY,
                  path === open
                    ? "bg-surface font-medium text-accent-strong dark:bg-muted"
                    : "hover:bg-surface/60 hover:text-accent-strong",
                  isDirectory && "text-accent-strong",
                  isDirectory && target === path && "bg-surface",
                )}
              >
                <Icon
                  aria-label={entry.kind}
                  className={cn(
                    "size-3.5 shrink-0",
                    isDirectory ? "text-accent" : "text-muted-foreground/60",
                  )}
                />
                <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                {entry.bytes === null ? null : (
                  <span className="shrink-0 text-[11px] font-normal tabular-nums text-muted-foreground">
                    {formatBytes(entry.bytes)}
                  </span>
                )}
                <Ago
                  value={entry.modifiedAt}
                  className="w-7 shrink-0 text-right text-[11px] font-normal text-muted-foreground"
                />
              </button>
            );
          })
        )}
        {listing.data?.truncated ? (
          <p className="px-2 py-2 text-xs text-muted-foreground">
            First {entries.length.toLocaleString("en-US")}
          </p>
        ) : null}
      </div>
    </>
  );

  return (
    <Split
      list={list}
      onBack={() => url.set({ file: null, path: directory }, true)}
      detail={
        open ? (
          <OpenFile
            key={open}
            workspaceId={workspaceId}
            path={open}
            entry={entries.find((entry) => entry.name === basename(open))}
            live={live}
            onDeleted={() => {
              url.set({ file: null, path: directory });
              directoryQuery.invalidate(key);
            }}
          />
        ) : null
      }
    />
  );
}
