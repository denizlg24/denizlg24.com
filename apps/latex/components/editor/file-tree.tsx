"use client";

import { type KeyboardEvent, useMemo, useRef, useState } from "react";
import type * as Y from "yjs";

import { Faces } from "@/components/faces";
import {
  ImageIcon,
  MoreIcon,
  PlusIcon,
  TextIcon,
  UploadIcon,
} from "@/components/icons";
import { Menu } from "@/components/menu";
import { toast } from "@/components/toast";
import { messageOf } from "@/lib/api";
import {
  addText,
  type ProjectFile,
  renameFile,
  settings,
  trashFile,
  untrashFile,
} from "@/lib/project/doc";
import { baseName, extension, normalizePath } from "@/lib/project/paths";
import {
  onePerPerson,
  type Peer,
  type ProjectSnapshot,
} from "@/lib/project/view";
import { addUpload } from "@/lib/upload";

interface Row {
  file: ProjectFile;
  folder: string | null;
}

/** Files in order, each knowing whether it is the first of its folder. */
function rows(files: ProjectFile[]): Row[] {
  const split = (path: string) => path.split("/").slice(0, -1).join("/");
  const sorted = [...files].sort((a, b) => {
    const [left, right] = [split(a.path), split(b.path)];
    return left === right
      ? a.path.localeCompare(b.path)
      : left.localeCompare(right);
  });
  let last = "";
  return sorted.map((file) => {
    const folder = split(file.path);
    const first = folder !== last;
    last = folder;
    return { file, folder: first ? folder : null };
  });
}

export function FileTree({
  doc,
  project,
  snapshot,
  open,
  peers,
  troubled,
  canWrite,
  onOpen,
}: {
  doc: Y.Doc;
  project: string;
  snapshot: ProjectSnapshot;
  open: string | null;
  peers: Peer[];
  /** Files the last build found an error in. */
  troubled: Set<string>;
  canWrite: boolean;
  onOpen: (id: string) => void;
}) {
  const [naming, setNaming] = useState<string | "new" | null>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  const list = useMemo(() => rows(snapshot.files), [snapshot.files]);

  const upload = async (chosen: File[]) => {
    setBusy(chosen.length);
    let last: string | null = null;
    for (const file of chosen) {
      try {
        const path = file.webkitRelativePath.split("/").slice(1, -1).join("/");
        last = await addUpload(doc, project, file, path);
      } catch (error) {
        toast(messageOf(error));
      }
      setBusy((left) => left - 1);
    }
    if (last) onOpen(last);
  };
  const name = (id: string, value: string) => {
    setNaming(null);
    const path = normalizePath(value);
    const now = snapshot.files.find((file) => file.id === id);
    if (!value.trim() || path === now?.path) return;
    if (!path) return toast("That is not a usable file name");
    if (
      snapshot.files.some(
        (file) =>
          file.id !== id && file.path.toLowerCase() === path.toLowerCase(),
      )
    )
      return toast(`There is already a ${path}`);
    if (now) renameFile(doc, id, path);
    else onOpen(addText(doc, /\.[^/]+$/.test(path) ? path : `${path}.tex`));
  };

  return (
    <div
      className="tree"
      data-over={over}
      onDragOver={(event) => {
        if (!canWrite || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (event.target === event.currentTarget) setOver(false);
      }}
      onDrop={(event) => {
        setOver(false);
        if (!canWrite || !event.dataTransfer.files.length) return;
        event.preventDefault();
        void upload([...event.dataTransfer.files]);
      }}
    >
      {canWrite && (
        <div className="tree-tools">
          <button
            type="button"
            className="quiet-button"
            onClick={() => setNaming("new")}
          >
            <PlusIcon /> New file
          </button>
          <button
            type="button"
            className="quiet-button"
            disabled={busy > 0}
            onClick={() => picker.current?.click()}
          >
            <UploadIcon /> {busy ? "Uploading…" : "Upload"}
          </button>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              void upload([...(event.target.files ?? [])]);
              event.target.value = "";
            }}
          />
        </div>
      )}
      <ul>
        {naming === "new" && (
          <li>
            <NameField
              value=""
              label="New file name"
              placeholder="sections/methods.tex"
              onDone={(value) => name("new", value)}
            />
          </li>
        )}
        {list.map(({ file, folder }) => {
          const here = onePerPerson(
            peers.filter((peer) => peer.file === file.id),
          );
          const nested = file.path.includes("/");
          return (
            <li key={file.id}>
              {folder && <span className="folder">{folder}</span>}
              {naming === file.id ? (
                <NameField
                  value={file.path}
                  label={`New name for ${file.path}`}
                  onDone={(value) => name(file.id, value)}
                />
              ) : (
                <div
                  className="file"
                  data-nested={nested}
                  data-open={file.id === open}
                >
                  <button
                    type="button"
                    title={file.path}
                    aria-current={file.id === open ? "true" : undefined}
                    onClick={() => onOpen(file.id)}
                  >
                    {file.kind === "text" ? <TextIcon /> : <ImageIcon />}
                    <span>{baseName(file.path)}</span>
                    {file.id === snapshot.main && (
                      <small title="The file that is typeset">main</small>
                    )}
                    {troubled.has(file.path) && (
                      <i role="img" aria-label="Has an error" />
                    )}
                  </button>
                  {here.length > 0 && <Faces people={here} most={3} />}
                  {canWrite && (
                    <Menu
                      label={`Actions for ${file.path}`}
                      trigger={<MoreIcon />}
                      items={[
                        {
                          label: "Rename or move",
                          run: () => setNaming(file.id),
                        },
                        extension(file.path) === "tex" &&
                          file.id !== snapshot.main && {
                            label: "Typeset this one",
                            run: () => settings(doc).set("main", file.id),
                          },
                        file.kind === "asset" && {
                          label: "Download",
                          href: `/api/projects/${project}/assets/${file.asset.sha}?name=${encodeURIComponent(baseName(file.path))}`,
                        },
                        {
                          label: "Delete",
                          danger: true,
                          run: () => {
                            trashFile(doc, file.id);
                            toast(`${file.path} is in Deleted files`);
                          },
                        },
                      ]}
                    />
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {snapshot.trash.length > 0 && canWrite && (
        <details className="trash">
          <summary>Deleted files ({snapshot.trash.length})</summary>
          <ul>
            {snapshot.trash.map((file) => (
              <li key={file.id}>
                <span title={file.path}>{file.path}</span>
                <button
                  type="button"
                  className="quiet-button"
                  onClick={() => untrashFile(doc, file.id)}
                >
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function NameField({
  value,
  label,
  placeholder,
  onDone,
}: {
  value: string;
  label: string;
  placeholder?: string;
  onDone: (value: string) => void;
}) {
  const settled = useRef(false);
  const finish = (next: string) => {
    if (settled.current) return;
    settled.current = true;
    onDone(next);
  };
  return (
    <input
      className="field"
      aria-label={label}
      placeholder={placeholder}
      defaultValue={value}
      spellCheck={false}
      // biome-ignore lint/a11y/noAutofocus: opened by asking to name the file
      autoFocus
      onFocus={(event) => {
        const dot = value.lastIndexOf(".");
        event.target.setSelectionRange(
          value.lastIndexOf("/") + 1,
          dot > 0 ? dot : value.length,
        );
      }}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter") finish(event.currentTarget.value);
        if (event.key === "Escape") finish(value);
      }}
      onBlur={(event) => finish(event.target.value)}
    />
  );
}
