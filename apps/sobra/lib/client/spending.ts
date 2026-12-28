import { sobraDate } from "@repo/schemas/sobra";
import { z } from "zod";

import { addDays, daysBetween } from "@/lib/money/dates";

const place = z
  .union([z.uuid(), z.literal("none")])
  .optional()
  .catch(undefined);
const minor = z.coerce.number().int().nonnegative().optional().catch(undefined);

/** What the address bar holds; anything unreadable falls back to no filter. */
const viewSchema = z.object({
  q: z.string().trim().max(80).catch(""),
  period: z
    .enum(["this", "last", "7d", "3m", "6m", "all", "custom"])
    .catch("this"),
  from: sobraDate.optional().catch(undefined),
  to: sobraDate.optional().catch(undefined),
  /** The bar that was picked: a day, or the first and last day of a wider one. */
  on: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}(_\d{4}-\d{2}-\d{2})?$/)
    .optional()
    .catch(undefined),
  budget: place,
  category: place,
  account: z.uuid().optional().catch(undefined),
  min: minor,
  max: minor,
  flow: z.enum(["spending", "in", "all"]).catch("spending"),
  sort: z.enum(["date", "shop", "amount"]).catch("date"),
  dir: z.enum(["asc", "desc"]).catch("desc"),
});

export type SpendingView = z.infer<typeof viewSchema>;
export type ViewPeriod = SpendingView["period"];

export const EMPTY_VIEW: SpendingView = viewSchema.parse({});

export const PERIODS: { value: ViewPeriod; label: string }[] = [
  { value: "this", label: "This month" },
  { value: "last", label: "Last month" },
  { value: "7d", label: "Last 7 days" },
  { value: "3m", label: "Three months" },
  { value: "6m", label: "Six months" },
  { value: "all", label: "All" },
  { value: "custom", label: "Custom" },
];

export const FLOWS: { value: SpendingView["flow"]; label: string }[] = [
  { value: "spending", label: "Spending" },
  { value: "in", label: "Money in" },
  { value: "all", label: "Everything" },
];

export function readView(params: URLSearchParams): SpendingView {
  return viewSchema.parse(Object.fromEntries(params));
}

/** Only what differs from the plain page, so its address stays clean. */
export function writeView(view: SpendingView): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(view)) {
    if (value === undefined || value === "") continue;
    if (value === Reflect.get(EMPTY_VIEW, key)) continue;
    params.set(key, String(value));
  }
  return params.toString();
}

export function isFiltered(view: SpendingView): boolean {
  return (
    writeView({ ...view, sort: EMPTY_VIEW.sort, dir: EMPTY_VIEW.dir }) !== ""
  );
}

/** How many filters are on, leaving out the search box beside the button. */
export function filterCount(view: SpendingView): number {
  return [
    view.period !== "this",
    view.budget ?? view.category,
    view.account,
    view.min ?? view.max,
    view.flow !== "spending",
  ].filter((value) => value !== undefined && value !== false).length;
}

export function pickedDays(
  view: SpendingView,
): { from: string; to: string } | null {
  if (!view.on) return null;
  const [from = "", to = from] = view.on.split("_");
  return { from, to };
}

/** The dates a view asks for when the API has no name for them. */
function dates(view: SpendingView, today: string) {
  if (view.period === "7d") return { from: addDays(today, -6), to: today };
  if (view.period === "custom") return { from: view.from, to: view.to };
  return null;
}

/** The API's query string, without paging. */
export function spendingRequest(view: SpendingView, today: string): string {
  const span = dates(view, today);
  const picked = pickedDays(view) ?? span;
  const params = new URLSearchParams();
  const set = (key: string, value: string | number | undefined) => {
    if (value !== undefined && value !== "") params.set(key, String(value));
  };
  set("period", span ? "all" : view.period);
  set("from", picked?.from);
  set("to", picked?.to);
  set("q", view.q);
  set("budget", view.budget);
  set("category", view.category);
  set("account", view.account);
  set("min", view.min);
  set("max", view.max);
  set("flow", view.flow);
  set("sort", view.sort);
  set("dir", view.dir);
  return params.toString();
}

export interface Bar {
  from: string;
  to: string;
  spentMinor: number;
}

const LONGEST_DAILY = 45;
const LONGEST_WEEKLY = 200;

/** One bar a day while they fit, then a week, then a calendar month. */
export function toBars(
  days: readonly { date: string; spentMinor: number }[],
  view: SpendingView,
  today: string,
): Bar[] {
  const span = dates(view, today);
  const shown = days.filter(
    ({ date }) =>
      !span || (date >= (span.from ?? date) && date <= (span.to ?? date)),
  );
  const first = shown[0]?.date;
  if (!first) return [];
  const slot = (date: string) => {
    if (shown.length <= LONGEST_DAILY) return date;
    if (shown.length <= LONGEST_WEEKLY) {
      return String(Math.floor(daysBetween(first, date) / 7));
    }
    return date.slice(0, 7);
  };
  return [...Map.groupBy(shown, (day) => slot(day.date)).values()].map(
    (group) => ({
      from: group[0]?.date ?? first,
      to: group.at(-1)?.date ?? first,
      spentMinor: group.reduce((sum, day) => sum + day.spentMinor, 0),
    }),
  );
}

export const barKey = (bar: Pick<Bar, "from" | "to">) =>
  bar.from === bar.to ? bar.from : `${bar.from}_${bar.to}`;
