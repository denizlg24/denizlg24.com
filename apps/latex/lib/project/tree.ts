import type { ProjectFile } from "./doc";
import { folderOf } from "./paths";

export type TreeRow =
  | { kind: "folder"; path: string; depth: number; open: boolean }
  | { kind: "file"; file: ProjectFile; depth: number };

/** What the file list shows, top to bottom: folders first, then files. */
export function treeRows(
  files: ProjectFile[],
  folders: string[],
  closed: ReadonlySet<string>,
): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (parent: string, depth: number) => {
    for (const path of folders
      .filter((folder) => folderOf(folder) === parent)
      .sort((a, b) => a.localeCompare(b))) {
      const open = !closed.has(path);
      rows.push({ kind: "folder", path, depth, open });
      if (open) walk(path, depth + 1);
    }
    for (const file of files
      .filter((entry) => folderOf(entry.path) === parent)
      .sort((a, b) => a.path.localeCompare(b.path)))
      rows.push({ kind: "file", file, depth });
  };
  walk("", 0);
  return rows;
}
