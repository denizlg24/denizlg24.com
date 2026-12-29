"use client";

import {
  type VivadoFile,
  type VivadoProjectFiles,
  vivadoPathSchema,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Input } from "@repo/ui/input";
import { Skeleton } from "@repo/ui/skeleton";
import { SearchField } from "@repo/ui/toolbar";
import { cn } from "@repo/ui/utils";
import {
  ChevronRight,
  Download,
  FilePlus,
  Loader2,
  Save,
  Trash2,
  Upload,
} from "lucide-react";
import { type DragEvent, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ArmedButton } from "./armed-button";
import { download } from "./download";
import { basename, byDirectory, dirname, joinPath } from "./files";
import { formatBytes, matchesQuery } from "./format";
import { useVivado } from "./host";
import { Ago, EmptyLine, LoadFailure, useAction } from "./marks";
import { errorMessage, filesQuery, type QueryState } from "./query";
import { Split } from "./split";
import { useUrlState } from "./use-url-state";

/** Unsaved text by path. Held by the page, so changing tabs loses nothing. */
export type Drafts = Record<string, string>;

const filePath = (projectId: string, path: string) =>
  `projects/${encodeURIComponent(projectId)}/file?path=${encodeURIComponent(path)}`;

function pathError(path: string): string | null {
  const result = vivadoPathSchema.safeParse(path);
  return result.success ? null : (result.error.issues[0]?.message ?? "Invalid");
}

const LINE_PX = 18;

function Editor({
  text,
  line,
  label,
  onChange,
  onSave,
}: {
  text: string;
  /** Scrolled to and selected when it is given. */
  line: number | null;
  label: string;
  onChange: (text: string) => void;
  onSave: () => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const initial = useRef(text);
  const lines = text.split("\n");
  const columns = lines.reduce(
    (most, each) => Math.max(most, each.replaceAll("\t", "        ").length),
    0,
  );
  const digits = String(lines.length).length;

  useEffect(() => {
    if (line === null || !area.current || !scroller.current) return;
    const all = initial.current.split("\n");
    const start = all
      .slice(0, line - 1)
      .reduce((sum, each) => sum + each.length + 1, 0);
    area.current.focus({ preventScroll: true });
    area.current.setSelectionRange(start, start + (all[line - 1]?.length ?? 0));
    scroller.current.scrollTop = Math.max(0, (line - 6) * LINE_PX);
  }, [line]);

  return (
    <div
      ref={scroller}
      className="min-h-0 flex-1 overflow-auto overscroll-contain"
    >
      <div className="flex min-h-full w-max min-w-full font-mono text-xs">
        <pre
          aria-hidden
          className="sticky left-0 shrink-0 select-none bg-background py-2 pr-3 pl-3 text-right text-muted-foreground/60"
          style={{ lineHeight: `${LINE_PX}px`, minWidth: `${digits + 4}ch` }}
        >
          {lines.map((_, index) => index + 1).join("\n")}
        </pre>
        <textarea
          ref={area}
          value={text}
          aria-label={label}
          rows={lines.length}
          cols={Math.max(columns + 2, 20)}
          wrap="off"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (
              (event.metaKey || event.ctrlKey) &&
              event.key.toLowerCase() === "s"
            ) {
              event.preventDefault();
              onSave();
            }
          }}
          className="flex-1 resize-none overflow-hidden bg-transparent py-2 pr-4 whitespace-pre text-accent-strong outline-none"
          style={{ lineHeight: `${LINE_PX}px`, tabSize: 4 }}
        />
      </div>
    </div>
  );
}

function OpenFile({
  projectId,
  path,
  line,
  draft,
  onDraft,
  onChanged,
  onDeleted,
}: {
  projectId: string;
  path: string;
  line: number | null;
  draft: string | undefined;
  onDraft: (text: string | undefined) => void;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const { client, downloadFile } = useVivado();
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = useAction();

  useEffect(() => {
    const abort = new AbortController();
    client
      .raw(filePath(projectId, path), { signal: abort.signal })
      .then((response) => response.text())
      .then((text) => {
        if (!abort.signal.aborted) setSaved(text);
      })
      .catch((cause: unknown) => {
        if (!abort.signal.aborted) setError(errorMessage(cause));
      });
    return () => abort.abort();
  }, [client, projectId, path]);

  const text = draft ?? saved;
  const dirty = draft !== undefined && draft !== saved;
  const save = () => {
    if (text === null || !dirty || pending) return;
    void run(async () => {
      await client.uploadFile<VivadoFile>(
        filePath(projectId, path),
        new File([text], basename(path), { type: "text/plain" }),
        { method: "PUT" },
      );
      setSaved(text);
      setError(null);
      onDraft(undefined);
      onChanged();
    });
  };

  return (
    <>
      <div className="flex min-h-10 shrink-0 items-center gap-1 border-b px-3">
        <span
          className="min-w-0 truncate font-mono text-xs text-accent-strong"
          title={path}
        >
          {path}
        </span>
        <span className="flex-1" />
        {dirty ? (
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onDraft(undefined)}
            >
              Revert
            </Button>
            <Button size="sm" disabled={pending} onClick={save}>
              {pending ? <Loader2 className="animate-spin" /> : <Save />}
              Save
            </Button>
          </>
        ) : null}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Download"
          title="Download"
          disabled={pending}
          onClick={() =>
            void run(() =>
              download(
                { client, downloadFile },
                filePath(projectId, path),
                basename(path),
              ),
            )
          }
        >
          <Download />
        </Button>
        <ArmedButton
          compact
          label="Delete"
          icon={<Trash2 />}
          onConfirm={async () => {
            await client.del(filePath(projectId, path));
            onDeleted();
          }}
        />
      </div>
      {text !== null ? (
        <Editor
          key={saved === null ? "draft" : "saved"}
          text={text}
          line={line}
          label={path}
          onChange={(next) => onDraft(next === saved ? undefined : next)}
          onSave={save}
        />
      ) : error ? (
        <div
          role="alert"
          className="px-3 py-4 text-[13px] text-status-critical"
        >
          {error}
        </div>
      ) : (
        <div className="flex flex-col gap-2 p-3" aria-hidden>
          {["w-1/3", "w-1/2", "w-2/5", "w-3/5", "w-1/4", "w-1/2"].map(
            (width, index) => (
              <Skeleton key={index} className={cn("h-3", width)} />
            ),
          )}
        </div>
      )}
    </>
  );
}

export function FilesTab({
  projectId,
  files,
  reload,
  drafts,
  onDraft,
}: {
  projectId: string;
  files: QueryState<VivadoProjectFiles>;
  reload: () => Promise<void>;
  drafts: Drafts;
  onDraft: (path: string, text: string | undefined) => void;
}) {
  const { client } = useVivado();
  const url = useUrlState();
  const open = url.get("file") || null;
  const line = Number(url.get("line")) || null;
  const [query, setQuery] = useState("");
  const [closed, setClosed] = useState<readonly string[]>([]);
  const [target, setTarget] = useState<string | null>(null);
  const [creating, setCreating] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const { pending, run } = useAction();

  const openFile = (path: string | null) => url.set({ file: path, line: null });
  const changed = () => filesQuery.invalidate(client, projectId);

  const upload = (list: FileList | null, directory: string) => {
    const chosen = [...(list ?? [])];
    if (chosen.length === 0) return;
    void run(async () => {
      try {
        for (const file of chosen) {
          const path = joinPath(directory, file.name);
          const problem = pathError(path);
          if (problem) throw new Error(`${file.name}: ${problem}`);
          await client.uploadFile<VivadoFile>(filePath(projectId, path), file, {
            method: "PUT",
          });
          onDraft(path, undefined);
        }
        toast.success(
          chosen.length === 1
            ? `${chosen[0]?.name} uploaded`
            : `${chosen.length} files uploaded`,
        );
      } finally {
        changed();
      }
    });
  };
  const dropOn = (directory: string) => ({
    onDragOver: (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setTarget(directory);
    },
    onDragLeave: () => setTarget(null),
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setTarget(null);
      upload(event.dataTransfer.files, directory);
    },
  });

  const all = files.data?.files ?? [];
  const shown = all.filter((file) => matchesQuery(query, [file.path]));
  const here = open ? dirname(open) : "";
  const newError = creating
    ? (pathError(creating) ??
      (all.some((file) => file.path === creating) ? "Exists" : null))
    : null;

  const list = (
    <>
      <div className="flex min-h-10 shrink-0 items-center gap-1 border-b px-3">
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder={files.data ? `${all.length} files` : "Files"}
          className="min-w-0 flex-1"
        />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="New file"
          title="New file"
          aria-expanded={creating !== null}
          onClick={() =>
            setCreating(creating === null ? joinPath(here, "") : null)
          }
        >
          <FilePlus />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Upload to ${here || "the project root"}`}
          title={`Upload to ${here || "/"}`}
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
            upload(event.target.files, here);
            event.target.value = "";
          }}
        />
      </div>
      {creating !== null ? (
        <form
          className="flex shrink-0 flex-col gap-1 border-b px-3 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!creating || newError) return;
            void run(async () => {
              await client.uploadFile<VivadoFile>(
                filePath(projectId, creating),
                new File([], basename(creating), { type: "text/plain" }),
                { method: "PUT" },
              );
              changed();
              setCreating(null);
              openFile(creating);
            });
          }}
        >
          <Input
            autoFocus
            value={creating}
            aria-label="Path"
            aria-invalid={newError ? true : undefined}
            placeholder="rtl/top.sv"
            spellCheck={false}
            autoCapitalize="off"
            onChange={(event) => setCreating(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setCreating(null);
            }}
            className="font-mono text-xs text-accent-strong placeholder:text-muted-foreground/60 md:text-xs"
          />
          {newError ? (
            <p role="alert" className="text-xs text-status-critical">
              {newError}
            </p>
          ) : null}
        </form>
      ) : null}
      <div
        className={cn(
          "min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 py-1",
          target === "" && "bg-surface/70",
        )}
        {...dropOn("")}
      >
        {!files.data ? (
          files.error ? (
            <div className="px-1.5">
              <LoadFailure error={files.error} onRetry={() => void reload()} />
            </div>
          ) : (
            <div className="flex flex-col gap-3 p-2" aria-hidden>
              {Array.from({ length: 8 }, (_, index) => (
                <Skeleton key={index} className="h-3 w-2/3" />
              ))}
            </div>
          )
        ) : shown.length === 0 ? (
          <div className="px-1.5">
            <EmptyLine label="No files" />
          </div>
        ) : (
          byDirectory(shown).map((directory) => {
            const folded = !query && closed.includes(directory.path);
            return (
              <div
                key={directory.path}
                {...dropOn(directory.path)}
                className={cn(
                  "rounded-md",
                  target === directory.path && "bg-surface/70",
                )}
              >
                {directory.path ? (
                  <button
                    type="button"
                    aria-expanded={!folded}
                    onClick={() =>
                      setClosed(
                        folded
                          ? closed.filter((path) => path !== directory.path)
                          : [...closed, directory.path],
                      )
                    }
                    className="flex h-7 w-full items-center gap-1 rounded-md px-1.5 text-left text-xs text-muted-foreground hover:text-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                  >
                    <ChevronRight
                      className={cn(
                        "size-3 shrink-0 transition-transform",
                        !folded && "rotate-90",
                      )}
                    />
                    <span className="min-w-0 truncate font-mono text-[11px]">
                      {directory.path}/
                    </span>
                  </button>
                ) : null}
                {folded
                  ? null
                  : directory.files.map((file) => (
                      <button
                        key={file.path}
                        type="button"
                        aria-current={file.path === open || undefined}
                        onClick={() => openFile(file.path)}
                        className={cn(
                          "flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                          directory.path && "pl-5.5",
                          file.path === open
                            ? "bg-surface font-medium text-accent-strong dark:bg-muted"
                            : "hover:bg-surface/60 hover:text-accent-strong",
                        )}
                      >
                        <span className="min-w-0 flex-1 truncate">
                          {basename(file.path)}
                        </span>
                        {drafts[file.path] !== undefined ? (
                          <span
                            role="img"
                            aria-label="Unsaved"
                            className="size-1.5 rounded-full bg-status-warning"
                          />
                        ) : null}
                        <span className="shrink-0 text-[11px] font-normal tabular-nums text-muted-foreground">
                          {formatBytes(file.bytes)}
                        </span>
                        <Ago
                          value={file.modifiedAt}
                          className="w-7 shrink-0 text-right text-[11px] font-normal text-muted-foreground"
                        />
                      </button>
                    ))}
              </div>
            );
          })
        )}
        {files.data?.truncated ? (
          <p className="px-2 py-2 text-xs text-muted-foreground">
            First {all.length} files
          </p>
        ) : null}
      </div>
    </>
  );

  return (
    <Split
      list={list}
      onBack={() => openFile(null)}
      detail={
        open ? (
          <OpenFile
            key={open}
            projectId={projectId}
            path={open}
            line={line}
            draft={drafts[open]}
            onDraft={(text) => onDraft(open, text)}
            onChanged={changed}
            onDeleted={() => {
              onDraft(open, undefined);
              openFile(null);
              changed();
            }}
          />
        ) : null
      }
    />
  );
}
