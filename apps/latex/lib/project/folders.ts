import type * as Y from "yjs";

import {
  addText,
  listFiles,
  listTrash,
  renameFile,
  trashFile,
  untrashFile,
} from "./doc";
import { baseName, folderOf, MAX_PATH, normalizePath } from "./paths";

/**
 * A folder exists while a file's path runs through it. One without files is
 * written down here, so it can be made first and filled later.
 */
const kept = (doc: Y.Doc): Y.Map<true> => doc.getMap("folders");

/** `a/b/c` → `a/b/c`, `a/b`, `a` */
function chain(folder: string): string[] {
  const found: string[] = [];
  for (let at = folder; at; at = folderOf(at)) found.push(at);
  return found;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const isInside = (path: string, folder: string): boolean =>
  folder === "" || path.startsWith(`${folder}/`);

function keptFolders(doc: Y.Doc): string[] {
  // Written by other people's browsers, so read as input.
  return [...kept(doc).keys()].filter((path) => normalizePath(path) === path);
}

export function listFolders(doc: Y.Doc): string[] {
  const found = new Set<string>();
  for (const path of [
    ...keptFolders(doc),
    ...listFiles(doc).map((file) => folderOf(file.path)),
  ])
    for (const folder of chain(path)) found.add(folder);
  return [...found].sort((a, b) => a.localeCompare(b));
}

/** The folders no file says exist. */
export function emptyFolders(doc: Y.Doc): string[] {
  const paths = listFiles(doc).map((file) => file.path);
  return listFolders(doc).filter(
    (folder) => !paths.some((path) => isInside(path, folder)),
  );
}

export function setEmptyFolders(doc: Y.Doc, wanted: string[]): void {
  for (const path of [...kept(doc).keys()]) kept(doc).delete(path);
  for (const path of wanted)
    if (normalizePath(path) === path) kept(doc).set(path, true);
}

/** Spelled as the folders that exist are: `Notes/a` goes into `notes`. */
export function placeIn(doc: Y.Doc, path: string): string {
  const safe = normalizePath(path);
  if (!safe) throw new Error("That is not a usable name");
  const parent = chain(folderOf(safe));
  const folders = listFolders(doc);
  for (const above of parent) {
    const known = folders.find((folder) => same(folder, above));
    if (known) return known + safe.slice(above.length);
  }
  return safe;
}

/** Throws when something other than `except` is at a path, or in its way. */
export function assertFree(doc: Y.Doc, path: string, except?: string): void {
  const above = chain(folderOf(path));
  for (const file of listFiles(doc)) {
    if (file.id === except) continue;
    if (same(file.path, path)) throw new Error(`There is already a ${path}`);
    if (above.some((folder) => same(folder, file.path)))
      throw new Error(`${file.path} is a file, not a folder`);
  }
  if (listFolders(doc).some((folder) => same(folder, path)))
    throw new Error(`There is already a folder called ${path}`);
}

export function createFile(doc: Y.Doc, path: string): string {
  const safe = placeIn(doc, path);
  assertFree(doc, safe);
  return addText(doc, safe);
}

export function createFolder(doc: Y.Doc, path: string): string {
  const safe = placeIn(doc, path);
  assertFree(doc, safe);
  kept(doc).set(safe, true);
  return safe;
}

/** A folder stays when the last file in it leaves, until it is deleted. */
function keep(doc: Y.Doc, folder: string): void {
  if (folder) kept(doc).set(folder, true);
}

export function moveFile(doc: Y.Doc, id: string, path: string): void {
  const file = listFiles(doc).find((entry) => entry.id === id);
  const safe = placeIn(doc, path);
  if (!file || file.path === safe) return;
  assertFree(doc, safe, id);
  doc.transact(() => {
    keep(doc, folderOf(file.path));
    renameFile(doc, id, safe);
  });
}

/** Two files at one path are told apart when read; a folder there is not. */
export function restoreFile(doc: Y.Doc, id: string): void {
  const file = listTrash(doc).find((entry) => entry.id === id);
  if (!file) return;
  const path = placeIn(doc, file.path);
  if (!listFiles(doc).some((entry) => same(entry.path, path)))
    assertFree(doc, path);
  doc.transact(() => {
    untrashFile(doc, id);
    if (path !== file.path) renameFile(doc, id, path);
  });
}

export function removeFile(doc: Y.Doc, id: string): void {
  const file = listFiles(doc).find((entry) => entry.id === id);
  if (!file) return;
  doc.transact(() => {
    keep(doc, folderOf(file.path));
    trashFile(doc, id);
  });
}

export function moveFolder(doc: Y.Doc, from: string, to: string): void {
  const safe = placeIn(doc, to);
  if (from === safe) return;
  if (isInside(safe, from)) throw new Error("A folder cannot go inside itself");
  const moving = listFiles(doc).filter((file) => isInside(file.path, from));
  const folders = listFolders(doc).filter(
    (folder) => folder === from || isInside(folder, from),
  );
  const moved = (path: string) => safe + path.slice(from.length);
  if (
    [...moving.map((file) => file.path), ...folders].some(
      (path) => moved(path).length > MAX_PATH,
    )
  )
    throw new Error("That path is too long");
  // Only the case changed: the name it would clash with is its own.
  if (!same(from, safe)) assertFree(doc, safe);
  doc.transact(() => {
    keep(doc, folderOf(from));
    for (const file of moving) renameFile(doc, file.id, moved(file.path));
    for (const folder of folders) {
      kept(doc).delete(folder);
      kept(doc).set(moved(folder), true);
    }
  });
}

/** Its files go to Deleted files, from where each can come back to its place. */
export function removeFolder(doc: Y.Doc, folder: string): number {
  const gone = listFiles(doc).filter((file) => isInside(file.path, folder));
  doc.transact(() => {
    keep(doc, folderOf(folder));
    for (const file of gone) trashFile(doc, file.id);
    for (const path of keptFolders(doc))
      if (path === folder || isInside(path, folder)) kept(doc).delete(path);
  });
  return gone.length;
}

/** Where something lands when it is dropped into a folder. */
export const pathIn = (folder: string, path: string): string =>
  folder ? `${folder}/${baseName(path)}` : baseName(path);
