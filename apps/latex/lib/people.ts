/** Dark enough for white text; far enough apart to tell two cursors apart. */
const COLOURS = [
  "#2743d6",
  "#a8330c",
  "#0b6b50",
  "#8a1550",
  "#6a3fc4",
  "#08637f",
  "#7a5200",
  "#a3172f",
];

export function colourFor(id: string): string {
  let hash = 0;
  for (const character of id)
    hash = (hash * 31 + (character.codePointAt(0) ?? 0)) >>> 0;
  return COLOURS[hash % COLOURS.length] ?? "#2743d6";
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  const first = [...(parts[0] ?? "")][0] ?? "?";
  const last = parts.length > 1 ? ([...(parts.at(-1) ?? "")][0] ?? "") : "";
  return (first + last).toUpperCase();
}
