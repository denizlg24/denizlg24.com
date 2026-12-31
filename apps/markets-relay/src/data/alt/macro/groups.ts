import { z } from "zod";
import { cached } from "../cache";
import { altText } from "../http";
import { AltBadRequest, type AltResult, AltUnavailable } from "../types";
import { figure } from "./calendar";

const kinds = ["sector", "industry", "country", "capitalization"] as const;
type Kind = (typeof kinds)[number];
const isKind = (value: string): value is Kind =>
  kinds.some((kind) => kind === value);

/** Overview, valuation, financial and performance. */
const views = ["110", "120", "160", "140"];

const groupSchema = z.object({
  columns: z.array(z.string()),
  rows: z
    .array(
      z.object({
        name: z.string(),
        values: z.record(z.string(), z.number().nullable()),
      }),
    )
    .min(1),
});
export type GroupBoard = z.infer<typeof groupSchema>;

const text = (html: string) =>
  html
    .replace(/<[^>]*>/g, "")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .trim();
const tableRows = (html: string) =>
  Array.from(html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi), (row) =>
    Array.from(
      (row[1] ?? "").matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi),
      (cell) => text(cell[1] ?? ""),
    ),
  );

/** One Finviz view: its headers and a number, or null, for each cell. */
export function parseGroups(html: string): GroupBoard {
  // Finviz leaves the header row open.
  const rows = tableRows(html.replace("</thead>", "</tr></thead>"));
  const headers = rows.find((row) => row[1] === "Name" && row.length > 3);
  if (!headers) return { columns: [], rows: [] };
  const columns = headers.slice(2);
  return {
    columns,
    rows: rows
      .filter(
        (row) => row.length === headers.length && /^\d+$/.test(row[0] ?? ""),
      )
      .map((row) => ({
        name: row[1] ?? "",
        values: Object.fromEntries(
          columns.map((column, i) => [column, figure(row[i + 2] ?? null)]),
        ),
      })),
  };
}

export function mergeGroups(boards: GroupBoard[]): GroupBoard {
  const rows = new Map<string, GroupBoard["rows"][number]>();
  for (const board of boards)
    for (const { name, values } of board.rows)
      rows.set(name, {
        name,
        values: { ...rows.get(name)?.values, ...values },
      });
  return {
    columns: [...new Set(boards.flatMap((board) => board.columns))],
    rows: [...rows.values()],
  };
}

export async function marketGroups(
  params: URLSearchParams,
): Promise<AltResult<GroupBoard>> {
  const by = params.get("by") ?? "sector";
  if (!isKind(by))
    throw new AltBadRequest(`by must be one of ${kinds.join(", ")}.`);
  const { value, fetchedAt, stale } = await cached({
    source: "finviz.groups",
    key: by,
    ttlMs: 15 * 60_000,
    versions: false,
    schema: groupSchema,
    load: async () => {
      const boards: GroupBoard[] = [];
      for (const view of views)
        boards.push(
          parseGroups(
            await altText(
              "Finviz",
              `https://finviz.com/groups?g=${by}&v=${view}&o=name`,
              { headers: { "User-Agent": "markets-relay-archive" } },
            ),
          ),
        );
      if (boards.some((board) => !board.rows.length))
        throw new AltUnavailable("Finviz's groups came in an unknown format.");
      return mergeGroups(boards);
    },
  });
  return { data: value, source: "Finviz groups", asOf: null, fetchedAt, stale };
}
