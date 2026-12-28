/** Shorter than this, a repeated passage is as likely a coincidence. */
const REPEAT = 4;

/**
 * A model's answer made fit to insert: no fence, no marker, and nothing that is
 * already on either side of the cursor.
 */
export function tidyCompletion(
  answer: string,
  before: string,
  after: string,
): string {
  let text = answer
    .replaceAll("<cursor/>", "")
    .replace(/^\s*```[a-z]*\n?/i, "")
    .replace(/\n?```\s*$/, "");
  // A word that follows directly needs the space the model left for it.
  const joins = /^[\p{L}\p{N}]/u.test(after);
  const trimmed = (value: string) =>
    joins ? value.replace(/\s*\n\s*$/, "") : value.trimEnd();
  text = trimmed(text);
  for (let size = Math.min(before.length, text.length); size >= REPEAT; size--)
    if (before.endsWith(text.slice(0, size))) {
      text = text.slice(size);
      break;
    }
  if (/\s$/.test(before)) text = text.trimStart();
  const next = after.trimStart();
  for (let size = Math.min(next.length, text.length); size >= REPEAT; size--)
    if (text.endsWith(next.slice(0, size))) {
      text = trimmed(text.slice(0, -size));
      break;
    }
  return text.trim() ? text : "";
}

/**
 * Whether a pause here is a place to offer words: something has been written,
 * and only closing marks follow on the line.
 */
export const worthCompleting = (before: string, after: string): boolean =>
  before.trim().length >= 12 && /^[ \t}\])$]*(?:\n|$)/.test(after);
