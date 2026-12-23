/**
 * Bookkeeping macOS leaves on a network drive: Finder's folder settings and
 * the `._` companion it writes beside files. Never something a person put there.
 */
export function isSystemFile(name: string): boolean {
  return name === ".DS_Store" || name.startsWith("._");
}
