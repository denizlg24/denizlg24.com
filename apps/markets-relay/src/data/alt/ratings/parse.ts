import type { Agency } from "./types";

/** A rating as one passage states it, before the filing is attached. */
export type Statement = {
  agency: Agency;
  rating: string;
  outlook: string | null;
  quote: string;
};

const moodys = new Set(
  "Aaa Aa1 Aa2 Aa3 A1 A2 A3 Baa1 Baa2 Baa3 Ba1 Ba2 Ba3 B1 B2 B3 Caa1 Caa2 Caa3".split(
    " ",
  ),
);
const letters = new Set(
  "AAA AA+ AA AA- A+ A A- BBB+ BBB BBB- BB+ BB BB- B+ B B- CCC+ CCC CCC-".split(
    " ",
  ),
);
const validFor = (agency: Agency, grade: string) =>
  agency === "Moody's" ? moodys.has(grade) : letters.has(grade);

const AGENCY =
  /Moody[’']?s(?:\s+Investors?\s+Services?,?(?:\s+Inc\b\.?)?|\s+Ratings)?|Standard\s*(?:&|and)\s*Poor[’']?s(?:\s+Ratings?\s+(?:Services|Group)|\s+Global\s+Ratings)?|S\s?&\s?P(?:\s+Global(?:\s+Ratings)?)?|Fitch(?:\s+Ratings)?,?(?:\s+Inc\b\.?)?/g;

// A bare "A" or "B" is only a grade where punctuation or "by" follows it.
const GRADE =
  /(?<![A-Za-z0-9&/+-])(?:Aaa|Aa[123]|A[123]|Baa[123]|Ba[123]|B[123]|Caa[123]|AAA|AA[+-]?|A[+-]|BBB[+-]?|BB[+-]?|B[+-]|CCC[+-]?|[AB](?=\s*(?:[(/,;|)]|$|by\b)))(?![A-Za-z0-9&+])/g;

const agencyOf = (name: string): Agency =>
  name.startsWith("Moody")
    ? "Moody's"
    : name.startsWith("Fitch")
      ? "Fitch"
      : "S&P";

export function outlookIn(text: string): string | null {
  const found =
    /\b(stable|positive|negative|developing|neg(?:ative)?\s+watch|watch\s+neg(?:ative)?|neg|pos)\b/i.exec(
      text,
    )?.[1];
  if (!found) return null;
  const word = found.toLowerCase().replace(/\s+/g, " ");
  if (word.includes("watch")) return "negative watch";
  return word === "neg" ? "negative" : word === "pos" ? "positive" : word;
}

type Token = { at: number; end: number; agency?: Agency; grade?: string };

const tokensOf = (text: string): Token[] =>
  [
    ...[...text.matchAll(AGENCY)].map((match) => ({
      at: match.index,
      end: match.index + match[0].length,
      agency: agencyOf(match[0]),
    })),
    ...[...text.matchAll(GRADE)].map((match) => ({
      at: match.index,
      end: match.index + match[0].length,
      grade: match[0],
    })),
  ].sort((a, b) => a.at - b.at);

/**
 * Matches grades to agencies in the three layouts term sheets use:
 * "Aa2 (Moody's)", "Moody's: Aa2" and "Moody's / S&P: Aa2 / AA".
 */
export function pairRatings(passage: string): Omit<Statement, "quote">[] {
  const tokens = tokensOf(passage);
  const out: Omit<Statement, "quote">[] = [];
  const add = (agency: Agency, grade: string, from: number, to: number) => {
    if (!validFor(agency, grade) || out.some((item) => item.agency === agency))
      return;
    out.push({
      agency,
      rating: grade,
      outlook: outlookIn(passage.slice(from, to)),
    });
  };
  const firstGrade = tokens.findIndex((token) => token.grade);
  if (firstGrade < 0) return out;
  const listed = tokens.slice(0, firstGrade);
  if (listed.length >= 2) {
    const grades = tokens.slice(firstGrade).filter((token) => token.grade);
    listed.forEach((token, index) => {
      const grade = grades[index];
      if (token.agency && grade?.grade)
        add(
          token.agency,
          grade.grade,
          grade.end,
          grades[index + 1]?.at ?? grade.end + 30,
        );
    });
    return out;
  }
  const gradeFirst = firstGrade === 0;
  tokens.forEach((token, index) => {
    const next = tokens[index + 1];
    if (!next) return;
    if (gradeFirst && token.grade && next.agency)
      add(next.agency, token.grade, token.end, next.at);
    if (!gradeFirst && token.agency && next.grade)
      add(
        token.agency,
        next.grade,
        next.end,
        tokens[index + 2]?.at ?? next.end + 30,
      );
  });
  return out;
}

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  rsquo: "’",
  lsquo: "‘",
  ldquo: "“",
  rdquo: "”",
  mdash: "—",
  ndash: "–",
};

const decode = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== "#") return entities[name.toLowerCase()] ?? whole;
    const code =
      name[1]?.toLowerCase() === "x"
        ? Number.parseInt(name.slice(2), 16)
        : Number(name.slice(1));
    if (code === 160) return " ";
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
  });

export function plainText(html: string): string {
  return decode(
    html
      .replace(/<(script|style|ix:header)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/\r?\n/g, " ")
      .replace(/<\/(?:p|div|tr|table|li|h\d)>|<br\s*\/?>/gi, "\n")
      .replace(/<\/t[dh]>/gi, " ")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n[\s]*/g, "\n");
}

/** Ratings of anything but senior unsecured debt are a different scale of risk. */
const JUNIOR =
  /preferred stock|preferred shares|depositary shares|\bsubordinated (?:notes|debentures|debt)|capital securities|senior secured|mortgage bonds|asset[- ]backed/i;

const LABEL =
  /\bratings?\b\s*[*†]*\s*(?:\([^)]{0,120}\))?\s*[*†0-9]{0,4}\s*(?::|$)/gim;
const AFTER_LABEL =
  /note:|a securities rating|a security rating|cusip|settlement date|trade date|denominations|principal amount|net proceeds|guarantee:|joint book|underwrit/i;

/** The ratings line of a pricing term sheet (FWP). */
export function termSheetRatings(html: string): Statement[] {
  const text = plainText(html);
  if (JUNIOR.test(text.slice(0, 3000))) return [];
  for (const match of text.matchAll(LABEL)) {
    const after = text.slice(match.index + match[0].length).slice(0, 260);
    const stop = AFTER_LABEL.exec(after)?.index ?? after.length;
    const passage = `${match[0]}${after.slice(0, stop)}`
      .replace(/\s+/g, " ")
      .trim();
    const found = pairRatings(passage);
    if (found.length)
      return found.map((item) => ({ ...item, quote: passage.slice(0, 300) }));
  }
  return [];
}

const cellsOf = (row: string) =>
  [...row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)]
    .map(([, cell = ""]) =>
      plainText(cell)
        .replace(/\([a-z]\)/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(Boolean);

const isAgencyCell = (cell: string) =>
  /^(Moody|Standard\s*(&|and)\s*Poor|S\s?&\s?P\b|Fitch)/.test(cell);

const gradeAt = (cell: string | undefined, agency: Agency) => {
  const grade = cell?.split(/[\s(]/)[0];
  return grade && validFor(agency, grade) ? grade : null;
};

function tableRatings(table: string, lead: string): Statement[] {
  const rows = [...table.matchAll(/<tr\b[\s\S]*?<\/tr>/gi)].map(([row]) =>
    cellsOf(row),
  );
  const first = rows.findIndex((cells) => isAgencyCell(cells[0] ?? ""));
  const out: Statement[] = [];
  const add = (
    agency: Agency,
    rating: string,
    outlook: string | null,
    cells: string[],
  ) => {
    if (!out.some((item) => item.agency === agency))
      out.push({
        agency,
        rating,
        outlook,
        quote: cells.join(" | ").slice(0, 300),
      });
  };

  // Debt classes down the side, agencies across the top.
  const header = rows.find(
    (cells) => cells.filter((cell) => isAgencyCell(cell)).length >= 2,
  );
  if (header) {
    const columns = header
      .filter((cell) => isAgencyCell(cell))
      .map((cell) => agencyOf(cell));
    for (const cells of rows) {
      if (
        !/^(senior unsecured|senior (long[- ]term )?debt|long[- ]term( senior)?( unsecured)? debt)/i.test(
          cells[0] ?? "",
        )
      )
        continue;
      columns.forEach((agency, index) => {
        const grade = gradeAt(cells[index + 1], agency);
        if (grade) add(agency, grade, null, cells);
      });
    }
    return out;
  }

  if (first < 0) return out;
  const heading = `${lead} ${rows.slice(0, first).flat().join(" ")}`;
  if (
    !/rating/i.test(heading) ||
    !/long[- ]term|senior unsecured|issuer/i.test(heading)
  )
    return out;
  // An issuer-default column ahead of the senior unsecured one (Ford's layout).
  const skipsIssuer =
    /(issuer\s+default|corporate\s*\/?\s*issuer)[\s\S]{0,80}senior unsecured/i.test(
      rows.slice(0, first).flat().join(" "),
    );
  for (const cells of rows.slice(first)) {
    const name = cells[0] ?? "";
    if (!isAgencyCell(name)) continue;
    const agency = agencyOf(name);
    const at = skipsIssuer
      ? 2
      : cells.findIndex((cell, index) => index > 0 && gradeAt(cell, agency));
    const grade = at > 0 ? gradeAt(cells[at], agency) : null;
    if (!grade) continue;
    const outlook = cells
      .slice(at + 1, at + 3)
      .map((cell) => outlookIn(cell))
      .find((found) => found !== null);
    add(agency, grade, outlook ?? null, cells);
  }
  return out;
}

const PROSE =
  /senior unsecured|long[- ]term debt (?:is|was|has been|remains) (?:currently )?rated|long[- ]term (?:debt |issuer |credit |corporate )?(?:credit )?ratings?/i;
const OTHER_ISSUER =
  /preferred|subordinated|subsidiar|\bbank\b|N\.A\.|credit company|insurance financial strength/i;
/** The scale itself, or a grade some event would have to reach. */
const NOT_A_RATING =
  /\brang(?:e|es|ing)\s+from\b|\b(?:below|above|lower than|higher than|falls? to|at least|minimum|downgraded? (?:to|below)|(?:if|unless|in the event|should)\b[^.]*\brat(?:ed|ings?))\b/i;

/** The credit rating table, or failing that the sentence, of a 10-K or 10-Q. */
export function periodicRatings(html: string): Statement[] {
  const out: Statement[] = [];
  for (const match of html.matchAll(/<table\b[\s\S]*?<\/table>/gi)) {
    const table = match[0];
    if (!/Moody|Fitch|Standard|S&(?:amp;)?P/.test(table)) continue;
    const lead = plainText(
      html.slice(Math.max(0, match.index - 6000), match.index),
    ).slice(-800);
    for (const found of tableRatings(table, lead))
      if (!out.some((item) => item.agency === found.agency)) out.push(found);
    if (out.length === 3) break;
  }
  if (out.length) return out;
  const text = plainText(html);
  for (const sentence of text.split(/(?<=\.)\s+(?=[A-Z])|\n/)) {
    if (
      sentence.length > 600 ||
      !PROSE.test(sentence) ||
      OTHER_ISSUER.test(sentence) ||
      NOT_A_RATING.test(sentence)
    )
      continue;
    for (const found of pairRatings(sentence))
      if (!out.some((item) => item.agency === found.agency))
        out.push({ ...found, quote: sentence.trim().slice(0, 400) });
  }
  return out;
}
