export const MAX_PATH = 240;

/**
 * A project path made safe to write under a build directory, or null when it
 * cannot be. Clients are untrusted: every path that leaves the shared document
 * for the filesystem goes through here.
 */
export function normalizePath(value: string): string | null {
  const path = value
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/)+/, "");
  if (!path || path.length > MAX_PATH || path.startsWith("/")) return null;
  if (/^[A-Za-z]:/.test(path)) return null;
  for (const character of path) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return null;
  }
  const parts = path.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return null;
  return path;
}

export const baseName = (path: string): string =>
  path.slice(path.lastIndexOf("/") + 1);

/** The folder a path is in; empty for the top of the project. */
export const folderOf = (path: string): string =>
  path.slice(0, Math.max(0, path.lastIndexOf("/")));

export const extension = (path: string): string => {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
};

const TEXT = new Set(
  "asy bbl bbx bib bst cbx cfg clo cls csv dat def dtx inc ins ist latex lbx lco ldf ltx lua md sty tex tikz tsv txt".split(
    " ",
  ),
);

export function isTextPath(path: string): boolean {
  const name = baseName(path).toLowerCase();
  if (["makefile", "latexmkrc", ".latexmkrc"].includes(name)) return true;
  const suffix = extension(path);
  return suffix === "" || TEXT.has(suffix);
}

/** `figure.png` → `figure (2).png` */
export function numbered(path: string, n: number): string {
  const slash = path.lastIndexOf("/") + 1;
  const name = path.slice(slash);
  const dot = name.lastIndexOf(".");
  return dot > 0
    ? `${path.slice(0, slash)}${name.slice(0, dot)} (${n})${name.slice(dot)}`
    : `${path} (${n})`;
}
