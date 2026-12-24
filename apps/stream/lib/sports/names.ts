/**
 * Two schedules rarely spell a team the same way: "Man Utd", "Manchester
 * United FC" and "Manchester Utd" are one club. Names are reduced to their
 * telling words, then compared as sets.
 */

const ALIASES: [RegExp, string][] = [
  [/\bman (?=city|utd|united)/g, "manchester "],
  [/\butd\b/g, "united"],
  [/\bnott ?m\b/g, "nottingham"],
  [/\b(sheff) (?=wed|utd|united|wednesday)/g, "sheffield "],
  [/\bwolves\b/g, "wolverhampton"],
  [/\bspurs\b/g, "tottenham"],
  [/\bqpr\b/g, "queens park rangers"],
  [/\bst\b/g, "saint"],
  [/\bparis (saint germain|sg)\b/g, "psg"],
  [/\batleti\b/g, "atletico madrid"],
  [/\bbarca\b/g, "barcelona"],
  [/\bmilano\b/g, "milan"],
  [/\binternazionale\b/g, "inter"],
  [/\binter milan\b/g, "inter"],
  [/\bmunchen\b/g, "munich"],
  [/\bkoln\b/g, "cologne"],
  [/\bbayern munich\b/g, "bayern"],
  [/\bmonchengladbach\b|\bm gladbach\b/g, "gladbach"],
  [/\blyonnais\b/g, "lyon"],
  [/\bbrestois\b/g, "brest"],
  [/\brennais\b/g, "rennes"],
  [/\bsporting (cp|lisbon|clube de portugal)\b/g, "sporting"],
  [/\bla (?=\w)/g, "los angeles "],
  [/\bny\b/g, "new york"],
  [/\bokc\b/g, "oklahoma city"],
  [/\bsixers\b/g, "76ers"],
  [/\busa\b|\bunited states\b/g, "usa"],
];

/** San Antonio's Spurs and Minnesota's Wolves are not the football clubs. */
const SPORT_ALIASES: Record<string, [RegExp, string][]> = {
  basketball: [
    [/\bspurs\b/g, "san antonio"],
    [/\bwolves\b/g, "timberwolves"],
    [/\bsan antonio san antonio\b/g, "san antonio"],
  ],
  cricket: [[/\bsixers\b/g, "six"]],
};

const FILLER =
  /\b(fc|cf|sc|ac|afc|cfc|bc|cd|sd|ud|rc|rcd|ssc|ss|as|us|ogc|losc|aj|sk|fk|bk|if|sv|tsg|vfb|vfl|rb|fsv|calcio|club|clube|clubul|de|do|da|the|and|\d{2}|1 ?\. ?fc|18\d\d|19\d\d)\b/g;

const WOMEN = /\b(women|womens|ladies|femenino|feminino|frauen|wfc|w)\b/;
const YOUTH = /\b(u ?-?(?:1[5-9]|2[0-3])|under (?:1[5-9]|2[0-3]))s?\b/;
const RESERVES = /\b(ii|b|reserves?)$/;

function plain(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/ø/gi, "o")
    .replace(/ı/g, "i")
    .replace(/ß/g, "ss")
    .replace(/['’.]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export interface TeamKey {
  words: ReadonlySet<string>;
  women: boolean;
  /** Set for under-21s, B teams and the like, which are not the first team. */
  squad: string | null;
}

export function teamKey(name: string, sport: string): TeamKey {
  let text = plain(name);
  const women = WOMEN.test(text);
  const youth = text.match(YOUTH)?.[0].replace(/\D/g, "");
  const reserves = RESERVES.test(text);
  text = text.replace(WOMEN, " ").replace(YOUTH, " ");
  if (reserves) text = text.replace(RESERVES, " ");
  for (const [pattern, to] of [...(SPORT_ALIASES[sport] ?? []), ...ALIASES]) {
    text = text.replace(pattern, to);
  }
  const trimmed = text.replace(FILLER, " ").trim();
  return {
    words: new Set((trimmed || text).split(/\s+/).filter(Boolean)),
    women,
    squad: youth ? `u${youth}` : reserves ? "reserves" : null,
  };
}

function within(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size === 0) return false;
  for (const word of a) if (!b.has(word)) return false;
  return true;
}

/** 2 for the same words, 1 when one name shortens the other, 0 otherwise. */
export function teamScore(a: TeamKey, b: TeamKey): 0 | 1 | 2 {
  if (a.squad !== b.squad) return 0;
  const forward = within(a.words, b.words);
  const backward = within(b.words, a.words);
  if (forward && backward) return 2;
  return forward || backward ? 1 : 0;
}

const VERSUS = /\s+(?:vs?\.?|versus|at|@)\s+/i;
/** Also separates things that aren't teams, as in "UFC 330 - Prelims". */
const DASH = /\s+[-–—]\s+/;

/** "Premier League: Arsenal vs Chelsea" as its two sides, or null. */
export function teamsInTitle(
  title: string,
  { dash = false }: { dash?: boolean } = {},
): [string, string] | null {
  const text = title.replace(/^[^:]*:\s+/, "");
  const sides = text.split(dash && !VERSUS.test(text) ? DASH : VERSUS);
  const [first, second] = sides;
  return sides.length === 2 && first?.trim() && second?.trim()
    ? [first.trim(), second.trim()]
    : null;
}

export function titleWords(title: string): ReadonlySet<string> {
  return new Set(plain(title).split(" ").filter(Boolean));
}
