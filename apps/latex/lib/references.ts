import "server-only";

import { z } from "zod";

import { HttpError } from "@/lib/http/route";

export interface Reference {
  key: string;
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  citations: number;
  url: string | null;
  bibtex: string;
}

const workSchema = z.object({
  id: z.string(),
  doi: z.string().nullish(),
  display_name: z.string().nullish(),
  publication_year: z.number().nullish(),
  type: z.string().nullish(),
  cited_by_count: z.number().catch(0),
  is_retracted: z.boolean().catch(false),
  authorships: z
    .array(
      z.object({ author: z.object({ display_name: z.string().nullish() }) }),
    )
    .catch([]),
  primary_location: z
    .object({
      source: z.object({ display_name: z.string().nullish() }).nullish(),
    })
    .nullish(),
  biblio: z
    .object({
      volume: z.string().nullish(),
      issue: z.string().nullish(),
      first_page: z.string().nullish(),
      last_page: z.string().nullish(),
    })
    .nullish(),
});
type Work = z.infer<typeof workSchema>;

/** Letters that do not come apart into a base letter and a mark. */
const WHOLE: Record<string, string> = {
  ł: "l",
  ø: "o",
  đ: "d",
  ð: "d",
  þ: "th",
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ı: "i",
};

const plain = (value: string) =>
  value
    .toLowerCase()
    .replace(/[łøđðþßæœı]/g, (letter) => WHOLE[letter] ?? letter)
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]+/g, "");

// Braces go: BibTeX counts even escaped ones, so a stray one ends the file.
const escapeTex = (value: string) =>
  value
    .replace(/<[^>]+>/g, "")
    .replace(/[{}\\]/g, "")
    .replace(/([&%$#_])/g, "\\$1");

const SMALL = new Set(
  "a an and at by for from in is of on or the to with".split(" "),
);

export function toReference(work: Work): Reference | null {
  const title = work.display_name?.trim();
  if (!title) return null;
  const authors = work.authorships.flatMap(({ author }) =>
    author.display_name ? [author.display_name] : [],
  );
  const surname = plain(authors[0]?.split(" ").at(-1) ?? "anon") || "anon";
  const word =
    title
      .split(/\s+/)
      .map(plain)
      .find((part) => part.length > 2 && !SMALL.has(part)) ?? "";
  const year = work.publication_year ?? null;
  const key = `${surname}${year ?? ""}${word}`;
  const venue = work.primary_location?.source?.display_name ?? null;
  const doi = work.doi?.replace(/^https?:\/\/doi\.org\//, "") ?? null;
  const conference = /proceedings|conference|workshop|symposium/i.test(
    venue ?? "",
  );
  const kind =
    work.type === "book"
      ? "book"
      : work.type === "dissertation"
        ? "phdthesis"
        : conference
          ? "inproceedings"
          : venue
            ? "article"
            : "misc";
  const holder: Record<string, string> = {
    article: "journal",
    inproceedings: "booktitle",
    book: "publisher",
    phdthesis: "school",
  };
  const { volume, issue, first_page, last_page } = work.biblio ?? {};
  const fields: [string, string | null | undefined][] = [
    ["title", `{${escapeTex(title)}}`],
    ["author", authors.map(escapeTex).join(" and ") || null],
    [holder[kind] ?? "howpublished", venue ? escapeTex(venue) : null],
    ["year", year ? `${year}` : null],
    ["volume", volume],
    ["number", issue],
    [
      "pages",
      first_page
        ? last_page && last_page !== first_page
          ? `${first_page}--${last_page}`
          : first_page
        : null,
    ],
    ["doi", doi],
  ];
  const body = fields
    .flatMap(([name, value]) => (value ? [`  ${name} = {${value}}`] : []))
    .join(",\n");
  return {
    key,
    title: title.replace(/<[^>]+>/g, ""),
    authors,
    year,
    venue,
    citations: work.cited_by_count,
    url: work.doi ?? work.id,
    bibtex: `@${kind}{${key},\n${body}\n}\n`,
  };
}

const FIELDS =
  "id,doi,display_name,publication_year,type,cited_by_count,is_retracted,authorships,primary_location,biblio";

export async function searchReferences(
  query: string,
  signal?: AbortSignal,
): Promise<Reference[]> {
  const url = new URL("https://api.openalex.org/works");
  url.searchParams.set("search", query);
  url.searchParams.set("per-page", "12");
  url.searchParams.set("select", FIELDS);
  const timeout = AbortSignal.timeout(12_000);
  let response: Response;
  try {
    response = await fetch(url, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch {
    throw new HttpError(502, "OpenAlex did not answer. Try again.");
  }
  if (!response.ok)
    throw new HttpError(502, "OpenAlex is not answering searches right now.");
  const { results } = z
    .object({ results: z.array(workSchema) })
    .parse(await response.json());
  return results.flatMap((work) => {
    const reference = work.is_retracted ? null : toReference(work);
    return reference ? [reference] : [];
  });
}
