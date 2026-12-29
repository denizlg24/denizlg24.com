/** Escaping the character itself would continue or end the line. */
const CONTROL: Record<string, string> = {
  "\t": "\\t",
  "\n": "\\n",
  "\r": "\\r",
  "\v": "\\v",
  "\f": "\\f",
};

/**
 * One Tcl word that substitutes to exactly `value`. Braces would need balanced
 * input, so every character Tcl could act on is escaped instead.
 */
export function tclWord(value: string): string {
  if (value === "") return "{}";
  return value.replace(
    /[\\{}[\]$"; #\t\n\r\v\f]/g,
    (character) => CONTROL[character] ?? `\\${character}`,
  );
}

export function tclList(values: readonly string[]): string {
  return `[list ${values.map(tclWord).join(" ")}]`;
}

/** One POSIX shell word. */
export function shellWord(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
