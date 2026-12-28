import diff from "fast-diff";
import * as Y from "yjs";

import { emptyFolders, setEmptyFolders } from "./folders";
import { extension, normalizePath, numbered } from "./paths";

/**
 * The shape of a project's shared document.
 *
 *   files      Y.Map<fileId, Y.Map>   path · text | asset · trashed
 *   folders    Y.Map<path, true>      ones that may have no file (folders.ts)
 *   settings   Y.Map                  main (fileId)
 *   proposals  Y.Map<id, Proposal>    edits the assistant offered
 *
 * Files are keyed by id, never by path, so a rename and an edit made at the
 * same moment both survive. A delete only sets `trashed`: removing the entry
 * would drop whatever a collaborator was typing into it.
 */
export interface AssetRef {
  sha: string;
  size: number;
}

type FileValue = string | boolean | AssetRef | Y.Text;
type FileMap = Y.Map<FileValue>;

export interface TextFile {
  id: string;
  path: string;
  kind: "text";
  text: Y.Text;
}
export interface AssetFile {
  id: string;
  path: string;
  kind: "asset";
  asset: AssetRef;
}
export type ProjectFile = TextFile | AssetFile;

export interface Proposal {
  file: string;
  /** Yjs relative positions: they move with the text around them. */
  from: string;
  to: string;
  before: string;
  after: string;
  why: string;
  by: string;
  at: number;
  state: "open" | "accepted" | "rejected";
  decidedBy?: string;
}

export const files = (doc: Y.Doc): Y.Map<FileMap> => doc.getMap("files");
export const settings = (doc: Y.Doc): Y.Map<string> => doc.getMap("settings");
export const proposals = (doc: Y.Doc): Y.Map<Proposal> =>
  doc.getMap("proposals");

function isAsset(value: FileValue | undefined): value is AssetRef {
  return (
    typeof value === "object" &&
    !(value instanceof Y.Text) &&
    typeof value.sha === "string" &&
    typeof value.size === "number"
  );
}

function readFile(id: string, entry: FileMap): ProjectFile | null {
  const raw = entry.get("path");
  const path = typeof raw === "string" ? normalizePath(raw) : null;
  if (!path) return null;
  const text = entry.get("text");
  if (text instanceof Y.Text) return { id, path, kind: "text", text };
  const asset = entry.get("asset");
  return isAsset(asset) ? { id, path, kind: "asset", asset } : null;
}

/**
 * Every live file at a unique path. Two people can create `intro.tex` at the
 * same moment and neither replica may lose one, so a clash is settled when the
 * tree is read: the smallest id keeps the name and the others are numbered.
 * Every replica holds the same ids, so every replica settles it the same way.
 */
export function listFiles(doc: Y.Doc): ProjectFile[] {
  const found: ProjectFile[] = [];
  for (const [id, entry] of files(doc)) {
    if (!(entry instanceof Y.Map) || entry.get("trashed") === true) continue;
    const file = readFile(id, entry);
    if (file) found.push(file);
  }
  found.sort((a, b) => (a.id < b.id ? -1 : 1));

  const claimed = new Set(found.map((file) => file.path.toLowerCase()));
  const taken = new Set<string>();
  const settled = found.map((file) => {
    if (!taken.has(file.path.toLowerCase())) {
      taken.add(file.path.toLowerCase());
      return file;
    }
    let n = 2;
    let path = numbered(file.path, n);
    while (taken.has(path.toLowerCase()) || claimed.has(path.toLowerCase())) {
      n += 1;
      path = numbered(file.path, n);
    }
    taken.add(path.toLowerCase());
    return { ...file, path };
  });
  return settled.sort((a, b) => a.path.localeCompare(b.path));
}

export function listTrash(doc: Y.Doc): ProjectFile[] {
  const found: ProjectFile[] = [];
  for (const [id, entry] of files(doc)) {
    if (!(entry instanceof Y.Map) || entry.get("trashed") !== true) continue;
    const file = readFile(id, entry);
    if (file) found.push(file);
  }
  return found.sort((a, b) => a.path.localeCompare(b.path));
}

export function mainFile(doc: Y.Doc): TextFile | null {
  const texts = listFiles(doc).filter(
    (file): file is TextFile => file.kind === "text",
  );
  const chosen = settings(doc).get("main");
  return (
    texts.find((file) => file.id === chosen) ??
    texts.find((file) => file.path === "main.tex") ??
    texts.find((file) => extension(file.path) === "tex") ??
    null
  );
}

export function addText(doc: Y.Doc, path: string, content = ""): string {
  const safe = normalizePath(path);
  if (!safe) throw new Error("That is not a usable file name");
  const id = crypto.randomUUID();
  const entry: FileMap = new Y.Map();
  entry.set("path", safe);
  entry.set("text", new Y.Text(content));
  files(doc).set(id, entry);
  return id;
}

export function addAsset(doc: Y.Doc, path: string, asset: AssetRef): string {
  const safe = normalizePath(path);
  if (!safe) throw new Error("That is not a usable file name");
  const id = crypto.randomUUID();
  const entry: FileMap = new Y.Map();
  entry.set("path", safe);
  entry.set("asset", asset);
  files(doc).set(id, entry);
  return id;
}

export function renameFile(doc: Y.Doc, id: string, path: string): void {
  const safe = normalizePath(path);
  if (!safe) throw new Error("That is not a usable file name");
  files(doc).get(id)?.set("path", safe);
}

export function trashFile(doc: Y.Doc, id: string): void {
  files(doc).get(id)?.set("trashed", true);
}

export function untrashFile(doc: Y.Doc, id: string): void {
  files(doc).get(id)?.delete("trashed");
}

/**
 * Turns `text` into `next` with the smallest set of edits, so a restore or an
 * import leaves untouched passages, and the cursors in them, where they are.
 */
export function rewrite(text: Y.Text, next: string): void {
  const before = text.toString();
  if (before === next) return;
  let index = 0;
  for (const [kind, chunk] of diff(before, next)) {
    if (kind === diff.EQUAL) index += chunk.length;
    else if (kind === diff.DELETE) text.delete(index, chunk.length);
    else {
      text.insert(index, chunk);
      index += chunk.length;
    }
  }
}

export interface ManifestFile {
  id: string;
  path: string;
  text?: string;
  asset?: AssetRef;
}
export interface Manifest {
  main: string | null;
  files: ManifestFile[];
  /** Only those without a file; left out when there are none. */
  folders?: string[];
}

export function toManifest(doc: Y.Doc): Manifest {
  const folders = emptyFolders(doc);
  return {
    ...(folders.length ? { folders } : {}),
    main: mainFile(doc)?.path ?? null,
    files: listFiles(doc).map((file) =>
      file.kind === "text"
        ? { id: file.id, path: file.path, text: file.text.toString() }
        : { id: file.id, path: file.path, asset: file.asset },
    ),
  };
}

export function fromManifest(manifest: Manifest): Y.Doc {
  const doc = new Y.Doc();
  doc.transact(() => {
    for (const file of manifest.files) {
      const id = file.asset
        ? addAsset(doc, file.path, file.asset)
        : addText(doc, file.path, file.text ?? "");
      if (file.path === manifest.main) settings(doc).set("main", id);
    }
    setEmptyFolders(doc, manifest.folders ?? []);
  });
  return doc;
}

/** Brings the live document back to a version, as ordinary mergeable edits. */
export function restoreManifest(
  doc: Y.Doc,
  manifest: Manifest,
  origin: unknown,
): void {
  doc.transact(() => {
    const all = files(doc);
    const wanted = new Set(manifest.files.map((file) => file.id));
    for (const file of listFiles(doc)) {
      if (!wanted.has(file.id)) trashFile(doc, file.id);
    }
    for (const file of manifest.files) {
      const entry = all.get(file.id);
      if (!entry) {
        if (file.asset) addAsset(doc, file.path, file.asset);
        else addText(doc, file.path, file.text ?? "");
        continue;
      }
      if (entry.get("trashed") === true) entry.delete("trashed");
      if (entry.get("path") !== file.path) entry.set("path", file.path);
      const text = entry.get("text");
      if (text instanceof Y.Text && file.text !== undefined)
        rewrite(text, file.text);
      else if (file.asset) entry.set("asset", file.asset);
    }
    setEmptyFolders(doc, manifest.folders ?? []);
    const main = manifest.files.find((file) => file.path === manifest.main);
    if (main) settings(doc).set("main", main.id);
  }, origin);
}
