/**
 * Blanks secrets out of text that arrives in pieces. The mask is as long as
 * what it covers, because web lines terminal output up by offset, and a tail
 * that could be the start of a secret waits for the next piece.
 */
export class StreamRedactor {
  #held = "";

  constructor(private readonly secrets: readonly string[]) {}

  push(chunk: string): string {
    const text = redactText(this.#held + chunk, this.secrets);
    const keep = this.#partialLength(text);
    this.#held = text.slice(text.length - keep);
    return text.slice(0, text.length - keep);
  }

  flush(): string {
    const rest = this.#held;
    this.#held = "";
    return rest;
  }

  #partialLength(text: string): number {
    let longest = 0;
    for (const secret of this.secrets) {
      const most = Math.min(secret.length - 1, text.length);
      for (let length = most; length > longest; length -= 1) {
        if (text.endsWith(secret.slice(0, length))) {
          longest = length;
          break;
        }
      }
    }
    return longest;
  }
}

export function redactText(text: string, secrets: readonly string[]): string {
  return secrets.reduce(
    (result, secret) => result.replaceAll(secret, "*".repeat(secret.length)),
    text,
  );
}
