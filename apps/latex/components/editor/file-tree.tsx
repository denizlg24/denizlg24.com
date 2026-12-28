"use client";

import {
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type * as Y from "yjs";

import { Faces } from "@/components/faces";
import {
  ChevronIcon,
  FolderIcon,
  ImageIcon,
  MoreIcon,
  NewFolderIcon,
  PlusIcon,
  TextIcon,
  UploadIcon,
} from "@/components/icons";
import { MenuAt, type MenuItems, type OpenMenu } from "@/components/menu";
import { toast } from "@/components/toast";
import { messageOf } from "@/lib/api";
import { type Dropped, readDropped } from "@/lib/dropped";
import { type ProjectFile, settings } from "@/lib/project/doc";
import {
  createFile,
  createFolder,
  isInside,
  moveFile,
  moveFolder,
  pathIn,
  removeFile,
  removeFolder,
  restoreFile,
} from "@/lib/project/folders";
import {
  baseName,
  extension,
  folderOf,
  normalizePath,
} from "@/lib/project/paths";
import { treeRows } from "@/lib/project/tree";
import {
  onePerPerson,
  type Peer,
  type ProjectSnapshot,
} from "@/lib/project/view";
import { addUpload } from "@/lib/upload";
import { MoveTo, type Moving } from "./move-to";

/** What is being named: something new in a folder, or something that exists. */
type Naming =
  | { kind: "new-file" | "new-folder"; folder: string }
  | { kind: "file" | "folder"; id: string };

const DRAGGED = "application/x-latex-entry";
const STEP = 16;
const indent = (depth: number) => ({ paddingLeft: 8 + depth * STEP });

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
  const [naming, setNaming] = useState<Naming | null>(null);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [moving, setMoving] = useState<Moving | null>(null);
  /** The folder a drag is over; empty for the top of the project. */
  const [target, setTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  const uploadTo = useRef("");
  const dragged = useRef<Moving | null>(null);
  const [closeMenu] = useState(() => () => setMenu(null));

  const { files, folders } = snapshot;
  const rows = useMemo(
    () => treeRows(files, folders, closed),
    [files, folders, closed],
  );

  const unfold = (folder: string) =>
    setClosed((now) => {
      const next = new Set(now);
      for (let at = folder; at; at = folderOf(at)) next.delete(at);
      return next;
    });
  const fold = (folder: string) => setClosed((now) => new Set(now).add(folder));

  // Held over a closed folder, a drag opens it to reach what is inside.
  const targetClosed = target !== null && closed.has(target);
  useEffect(() => {
    if (!target || !targetClosed) return;
    const timer = setTimeout(
      () =>
        setClosed((now) => {
          const next = new Set(now);
          next.delete(target);
          return next;
        }),
      600,
    );
    return () => clearTimeout(timer);
  }, [target, targetClosed]);

  const attempt = (what: () => void) => {
    try {
      what();
    } catch (error) {
      toast(messageOf(error));
    }
  };

  const upload = async (chosen: Dropped[], into: string) => {
    if (!chosen.length) return;
    unfold(into);
    setBusy((now) => now + chosen.length);
    let last: string | null = null;
    for (const { file, folder } of chosen) {
      try {
        const path = [into, folder].filter(Boolean).join("/");
        last = await addUpload(doc, project, file, path);
      } catch (error) {
        toast(messageOf(error));
      }
      setBusy((left) => left - 1);
    }
    // One file is opened to be looked at; many are only put away.
    if (last && chosen.length === 1) onOpen(last);
  };
  const pick = (folder: string) => {
    uploadTo.current = folder;
    picker.current?.click();
  };

  const move = ({ kind, id, path }: Moving, folder: string) => {
    if (folderOf(path) === folder || (kind === "folder" && id === folder))
      return;
    attempt(() => {
      if (kind === "file") moveFile(doc, id, pathIn(folder, path));
      else moveFolder(doc, id, pathIn(folder, path));
      unfold(folder);
    });
  };

  const name = (value: string) => {
    const now = naming;
    setNaming(null);
    const typed = value.trim().replace(/\/+$/, "");
    if (!now || !typed) return;
    if (!normalizePath(typed)) return toast("That is not a usable name");
    attempt(() => {
      if ("folder" in now) {
        const path = now.folder ? `${now.folder}/${typed}` : typed;
        if (now.kind === "new-folder") createFolder(doc, path);
        else
          onOpen(createFile(doc, /\.[^/]+$/.test(path) ? path : `${path}.tex`));
        unfold(now.folder);
        return;
      }
      const was =
        now.kind === "folder"
          ? now.id
          : files.find((file) => file.id === now.id)?.path;
      if (was === undefined) return;
      const path = folderOf(was) ? `${folderOf(was)}/${typed}` : typed;
      if (now.kind === "folder") moveFolder(doc, now.id, path);
      else moveFile(doc, now.id, path);
    });
  };

  const inside = (folder: string): MenuItems => [
    {
      label: "New file",
      run: () => {
        unfold(folder);
        setNaming({ kind: "new-file", folder });
      },
    },
    {
      label: "New folder",
      run: () => {
        unfold(folder);
        setNaming({ kind: "new-folder", folder });
      },
    },
    { label: "Upload files", run: () => pick(folder) },
  ];
  const folderItems = (path: string): MenuItems => [
    ...inside(path),
    { label: "Rename", run: () => setNaming({ kind: "folder", id: path }) },
    {
      label: "Move to…",
      run: () => setMoving({ kind: "folder", id: path, path }),
    },
    {
      label: "Delete",
      danger: true,
      run: () => {
        const gone = removeFolder(doc, path);
        if (gone)
          toast(
            `${gone === 1 ? "Its file is" : `Its ${gone} files are`} in Deleted files`,
          );
      },
    },
  ];
  const fileItems = (file: ProjectFile): MenuItems => [
    canWrite && {
      label: "Rename",
      run: () => setNaming({ kind: "file", id: file.id }),
    },
    canWrite &&
      folders.length > 0 && {
        label: "Move to…",
        run: () => setMoving({ kind: "file", id: file.id, path: file.path }),
      },
    canWrite &&
      extension(file.path) === "tex" &&
      file.id !== snapshot.main && {
        label: "Typeset this one",
        run: () => settings(doc).set("main", file.id),
      },
    file.kind === "asset" && {
      label: "Download",
      href: `/api/projects/${project}/assets/${file.asset.sha}?name=${encodeURIComponent(baseName(file.path))}`,
    },
    canWrite && {
      label: "Delete",
      danger: true,
      run: () => {
        removeFile(doc, file.id);
        toast(`${file.path} is in Deleted files`);
      },
    },
  ];

  const showMenu = (event: MouseEvent, label: string, items: MenuItems) => {
    // Text being named keeps the browser's own menu, for pasting.
    if (event.target instanceof HTMLInputElement) return;
    if (!items.some(Boolean)) return;
    event.preventDefault();
    event.stopPropagation();
    const { currentTarget } = event;
    const box = currentTarget.getBoundingClientRect();
    // A click on the dots, or the menu key, has no useful place of its own.
    const pointed = event.type === "contextmenu" && event.clientX > 0;
    setMenu({
      label,
      items,
      x: pointed ? event.clientX : box.left,
      y: pointed ? event.clientY : box.bottom,
      from:
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null,
    });
  };

  const accepts = ({ dataTransfer }: DragEvent) =>
    canWrite &&
    (dataTransfer.types.includes("Files") ||
      dataTransfer.types.includes(DRAGGED));
  const folderUnder = ({ target: under }: DragEvent): string =>
    (under instanceof Element &&
      under.closest<HTMLElement>("[data-folder]")?.dataset.folder) ||
    "";
  const drag = (entry: Moving) => ({
    draggable: canWrite && naming === null,
    onDragStart: (event: DragEvent) => {
      dragged.current = entry;
      event.dataTransfer.setData(DRAGGED, entry.id);
      event.dataTransfer.effectAllowed = "move";
    },
    onDragEnd: () => {
      dragged.current = null;
      setTarget(null);
    },
  });
  const over = (folder: string) =>
    Boolean(target) && (folder === target || isInside(folder, target ?? ""));

  const newName = (folder: string, depth: number) =>
    naming &&
    (naming.kind === "new-file" || naming.kind === "new-folder") &&
    naming.folder === folder && (
      <li key="naming">
        <div className="naming" style={indent(depth)}>
          {naming.kind === "new-folder" ? <FolderIcon /> : <TextIcon />}
          <NameField
            value=""
            label={
              naming.kind === "new-folder" ? "New folder name" : "New file name"
            }
            placeholder={naming.kind === "new-folder" ? "figures" : "intro.tex"}
            onDone={name}
          />
        </div>
      </li>
    );

  return (
    <>
      <div
        className="tree"
        data-over={target === ""}
        onContextMenu={(event) =>
          canWrite && showMenu(event, "Project files", inside(""))
        }
        onDragOver={(event) => {
          if (!accepts(event)) return;
          event.preventDefault();
          const folder = folderUnder(event);
          event.dataTransfer.dropEffect = dragged.current ? "move" : "copy";
          setTarget(folder);
        }}
        onDragLeave={(event) => {
          const { relatedTarget, currentTarget } = event;
          if (
            !(relatedTarget instanceof Node) ||
            !currentTarget.contains(relatedTarget)
          )
            setTarget(null);
        }}
        onDrop={(event) => {
          setTarget(null);
          if (!accepts(event)) return;
          event.preventDefault();
          const folder = folderUnder(event);
          const entry = dragged.current;
          dragged.current = null;
          if (entry) return move(entry, folder);
          readDropped(event.dataTransfer).then(
            (found) => upload(found, folder),
            (error: unknown) => toast(messageOf(error)),
          );
        }}
      >
        {canWrite && (
          <div className="tree-tools">
            <button
              type="button"
              className="quiet-button"
              onClick={() => setNaming({ kind: "new-file", folder: "" })}
            >
              <PlusIcon /> New file
            </button>
            <span className="note" role="status">
              {busy > 0 && `${busy} uploading`}
            </span>
            <button
              type="button"
              className="icon-button"
              aria-label="New folder"
              title="New folder"
              onClick={() => setNaming({ kind: "new-folder", folder: "" })}
            >
              <NewFolderIcon />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Upload files"
              title="Upload files"
              onClick={() => pick("")}
            >
              <UploadIcon />
            </button>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                const chosen = [...(event.target.files ?? [])];
                void upload(
                  chosen.map((file) => ({ file, folder: "" })),
                  uploadTo.current,
                );
                event.target.value = "";
              }}
            />
          </div>
        )}
        <ul>
          {newName("", 0)}
          {rows.map((row) => {
            if (row.kind === "folder") {
              const { path, depth, open: isOpen } = row;
              const isNamed = naming?.kind === "folder" && naming.id === path;
              const hidesTrouble =
                !isOpen && [...troubled].some((file) => isInside(file, path));
              return [
                <li key={`folder:${path}`} data-folder={path}>
                  {isNamed ? (
                    <div className="naming" style={indent(depth)}>
                      <FolderIcon />
                      <NameField
                        value={baseName(path)}
                        label={`New name for ${path}`}
                        onDone={name}
                      />
                    </div>
                  ) : (
                    <div
                      className="file"
                      data-over={over(path)}
                      {...drag({ kind: "folder", id: path, path })}
                      onContextMenu={(event) =>
                        canWrite && showMenu(event, path, folderItems(path))
                      }
                    >
                      <button
                        type="button"
                        title={path}
                        style={indent(depth)}
                        aria-expanded={isOpen}
                        onClick={() => (isOpen ? fold(path) : unfold(path))}
                      >
                        <ChevronIcon open={isOpen} />
                        <span>{baseName(path)}</span>
                        {hidesTrouble && (
                          <i role="img" aria-label="Has an error inside" />
                        )}
                      </button>
                      {canWrite && (
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={`Actions for ${path}`}
                          aria-haspopup="menu"
                          onClick={(event) =>
                            showMenu(event, path, folderItems(path))
                          }
                        >
                          <MoreIcon />
                        </button>
                      )}
                    </div>
                  )}
                </li>,
                isOpen && newName(path, depth + 1),
              ];
            }
            const { file, depth } = row;
            const here = onePerPerson(
              peers.filter((peer) => peer.file === file.id),
            );
            const items = fileItems(file);
            return (
              <li key={file.id} data-folder={folderOf(file.path)}>
                {naming?.kind === "file" && naming.id === file.id ? (
                  <div className="naming" style={indent(depth)}>
                    {file.kind === "text" ? <TextIcon /> : <ImageIcon />}
                    <NameField
                      value={baseName(file.path)}
                      label={`New name for ${file.path}`}
                      onDone={name}
                    />
                  </div>
                ) : (
                  <div
                    className="file"
                    data-open={file.id === open}
                    data-over={over(folderOf(file.path))}
                    {...drag({ kind: "file", id: file.id, path: file.path })}
                    onContextMenu={(event) => showMenu(event, file.path, items)}
                  >
                    <button
                      type="button"
                      title={file.path}
                      style={indent(depth)}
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
                    {items.some(Boolean) && (
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`Actions for ${file.path}`}
                        aria-haspopup="menu"
                        onClick={(event) => showMenu(event, file.path, items)}
                      >
                        <MoreIcon />
                      </button>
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
                    onClick={() => attempt(() => restoreFile(doc, file.id))}
                  >
                    Restore
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      {menu && <MenuAt menu={menu} onClose={closeMenu} />}
      <MoveTo
        moving={moving}
        folders={folders}
        onClose={() => setMoving(null)}
        onMove={move}
      />
    </>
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
      autoCapitalize="off"
      // biome-ignore lint/a11y/noAutofocus: opened by asking to name the file
      autoFocus
      onFocus={(event) => {
        const dot = value.lastIndexOf(".");
        event.target.setSelectionRange(0, dot > 0 ? dot : value.length);
      }}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter") finish(event.currentTarget.value);
        if (event.key === "Escape") finish(value);
      }}
      onBlur={(event) => finish(event.target.value)}
    />
  );
}
