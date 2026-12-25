/**
 * The site's own small language model: it has read nothing but the tags on the
 * projects, so its next word is a count, and its attention is shared tags.
 */
export interface Token {
  token: string;
  probability: number;
}

export function tagCounts(
  projects: readonly { tags: readonly string[] }[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { tags } of projects) {
    for (const tag of new Set(tags)) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return counts;
}

/** Softmax over log-counts: 1 keeps the counts, lower sharpens, higher flattens. */
export function nextTokens(
  counts: ReadonlyMap<string, number>,
  temperature: number,
): Token[] {
  const heat = Math.max(temperature, 0.01);
  const entries = [...counts].filter(([, count]) => count > 0);
  const top = Math.max(...entries.map(([, count]) => Math.log(count)));
  const scores = entries.map(
    ([token, count]) =>
      [token, Math.exp((Math.log(count) - top) / heat)] as const,
  );
  const sum = scores.reduce((total, [, score]) => total + score, 0);
  return scores
    .map(([token, score]) => ({ token, probability: score / sum }))
    .sort(
      (a, b) => b.probability - a.probability || a.token.localeCompare(b.token),
    );
}

/** `random` is within 0..1, as from Math.random(). */
export function sampleToken(
  tokens: readonly Token[],
  random: number,
): string | undefined {
  let left = random;
  for (const { token, probability } of tokens) {
    left -= probability;
    if (left < 0) return token;
  }
  return tokens.at(-1)?.token;
}

export interface AttentionLink {
  /** Indexes into the list of projects, from < to. */
  from: number;
  to: number;
  /** Cosine similarity of the two tag sets, 0..1. */
  weight: number;
}

export function attentionLinks(
  projects: readonly { tags: readonly string[] }[],
): AttentionLink[] {
  const sets = projects.map(({ tags }) => new Set(tags));
  return sets.flatMap((a, from) =>
    sets.slice(from + 1).flatMap((b, offset) => {
      const shared = [...a].filter((tag) => b.has(tag)).length;
      if (shared === 0) return [];
      const weight = shared / Math.sqrt(a.size * b.size);
      return [{ from, to: from + 1 + offset, weight }];
    }),
  );
}
