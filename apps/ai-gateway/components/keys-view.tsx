"use client";

import { FilterBar } from "@repo/console/filter-bar";
import { EmptyLine, ROW_CONTROL, ROW_LINK } from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import {
  formatSort,
  parseSort,
  sortRows,
  toggleSort,
} from "@repo/console/sort";
import { LABEL_CLASS, SortHeader } from "@repo/console/sort-header";
import { useNow } from "@repo/console/use-now";
import { useUrlState } from "@repo/console/use-url-state";
import { Meter } from "@repo/ui/meter";
import { Switch } from "@repo/ui/switch";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { setKeyEnabled } from "@/app/actions/keys";
import { count } from "@/lib/format";
import {
  KEY_STATE_LABEL,
  KEY_STATES,
  type KeyRow,
  keyState,
  limitUse,
} from "@/lib/key-model";
import { Sparkline } from "./charts";
import { Dot } from "./status";
import { head, row, TR } from "./table";
import { Ago } from "./time";
import { useRun } from "./use-run";

const SORTS = ["name", "month", "limit", "used"] as const;
type Sort = (typeof SORTS)[number];
const COLUMNS =
  "grid-cols-[minmax(0,1fr)_5rem_2.75rem_2rem] md:grid-cols-[minmax(0,1fr)_8rem_6rem_4rem_9rem_2.75rem_2rem]";
const MD = "hidden md:block";

/** The fullest of the limits that fill up. */
function tightest(key: KeyRow) {
  return limitUse(key)
    .flatMap((use) =>
      use.limit === null ? [] : [{ ...use, share: use.used / use.limit }],
    )
    .sort((a, b) => b.share - a.share)[0];
}

const FILL = {
  active: "bg-status-good",
  disabled: "bg-muted-foreground/40",
  expired: "bg-status-warning",
  revoked: "bg-status-critical",
} as const;

export function KeysView({
  keys,
  trends,
  models,
}: {
  keys: KeyRow[];
  trends: Record<string, number[]>;
  models: string[];
}) {
  const url = useUrlState();
  const now = useNow(30_000);
  const { run, pending } = useRun();
  const query = url.get("q");
  const states = url.getAll("state");
  const tags = url.getAll("tag");
  const allowed = url.getAll("model");
  const sort = parseSort<Sort>(url.get("sort"), SORTS, {
    key: "name",
    desc: false,
  });
  const shown = sortRows(
    keys.filter((key) => {
      const state = keyState(key, now);
      return (
        // Revoked keys stay out until asked for: they pile up.
        (states.length === 0 ? state !== "revoked" : states.includes(state)) &&
        (tags.length === 0 || key.tags.some((tag) => tags.includes(tag))) &&
        (allowed.length === 0 ||
          key.models.length === 0 ||
          key.models.some((model) => allowed.includes(model))) &&
        matchesQuery(query, [key.name, key.prefix, key.notes, ...key.tags])
      );
    }),
    sort,
    (key, by) =>
      by === "name"
        ? key.name
        : by === "month"
          ? key.usage.month.tokens
          : by === "limit"
            ? (tightest(key)?.share ?? null)
            : key.lastUsedAt,
  );
  const onSort = (column: Sort) =>
    url.set({
      sort: formatSort(toggleSort(sort, column, ["month", "limit", "used"])),
    });
  const allTags = [...new Set(keys.flatMap((key) => key.tags))].sort();

  return (
    <>
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Name, prefix, tag"
        shown={shown.length}
        total={keys.length}
        facets={[
          {
            key: "state",
            label: "State",
            options: KEY_STATES.map((state) => ({
              value: state,
              label: KEY_STATE_LABEL[state],
              icon: <Dot fill={FILL[state]} />,
              hint: keys.filter((key) => keyState(key, now) === state).length,
            })),
            selected: states,
            onChange: (value) => url.set({ state: value }),
          },
          {
            key: "tag",
            label: "Tag",
            options: allTags.map((tag) => ({ value: tag, label: tag })),
            selected: tags,
            onChange: (value) => url.set({ tag: value }),
          },
          {
            key: "model",
            label: "Model",
            options: models.map((model) => ({ value: model, label: model })),
            selected: allowed,
            onChange: (value) => url.set({ model: value }),
          },
        ]}
      />
      {shown.length === 0 ? (
        <EmptyLine label={keys.length === 0 ? "No keys" : "No matches"} />
      ) : (
        <div>
          <div className={head(COLUMNS)}>
            <SortHeader column="name" sort={sort} onSort={onSort}>
              Key
            </SortHeader>
            <span className={cn(LABEL_CLASS, MD)}>Models</span>
            <span className={cn(LABEL_CLASS, MD)}>14 days</span>
            <SortHeader
              column="month"
              sort={sort}
              onSort={onSort}
              align="end"
              className="hidden md:inline-flex"
            >
              Month
            </SortHeader>
            <SortHeader column="limit" sort={sort} onSort={onSort}>
              Limit
            </SortHeader>
            <SortHeader column="used" sort={sort} onSort={onSort} align="end">
              Used
            </SortHeader>
            <span className="sr-only">Enabled</span>
          </div>
          <ul>
            {shown.map((key) => {
              const state = keyState(key, now);
              const tight = tightest(key);
              const dead = state === "revoked";
              return (
                <li key={key.id} className={TR}>
                  <div
                    className={row(
                      COLUMNS,
                      "min-h-12 text-xs text-muted-foreground",
                      state !== "active" && "opacity-70",
                    )}
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="flex min-w-0 items-center gap-2">
                        <Dot
                          fill={
                            key.usage.live > 0 ? "bg-status-info" : FILL[state]
                          }
                          pulse={key.usage.live > 0}
                          label={KEY_STATE_LABEL[state]}
                        />
                        <Link href={`/keys/${key.id}`} className={ROW_LINK}>
                          {key.name}
                        </Link>
                        {state === "active" ? null : (
                          <span className="shrink-0">
                            {KEY_STATE_LABEL[state]}
                          </span>
                        )}
                      </span>
                      <span className="flex min-w-0 gap-2 pl-3.5">
                        <span className="shrink-0 font-mono text-[11px]">
                          {key.prefix}…
                        </span>
                        <span className="truncate">{key.tags.join(" ")}</span>
                      </span>
                    </span>
                    <span className={cn(MD, "truncate font-mono text-[11px]")}>
                      {key.models.join(", ") || "all"}
                    </span>
                    <span className={MD}>
                      <Sparkline
                        values={trends[key.id] ?? []}
                        label={`Tokens of ${key.name} over 14 days`}
                      />
                    </span>
                    <span className={cn(MD, "text-right tabular-nums")}>
                      {count(key.usage.month.tokens)}
                    </span>
                    <span className="flex min-w-0 flex-col gap-1">
                      {tight ? (
                        <>
                          <span className="flex justify-between gap-2 truncate tabular-nums">
                            <span className="text-accent-strong">
                              {count(tight.used)}
                              <span className="hidden text-muted-foreground md:inline">
                                {" "}
                                / {count(tight.limit)}
                              </span>
                            </span>
                            <span className="truncate">{tight.short}</span>
                          </span>
                          <Meter
                            value={tight.share}
                            tone={
                              tight.share >= 1
                                ? "critical"
                                : tight.share >= 0.8
                                  ? "warning"
                                  : "default"
                            }
                            className="h-0.5"
                          />
                        </>
                      ) : (
                        "—"
                      )}
                    </span>
                    <span className="text-right">
                      <Ago at={key.lastUsedAt} />
                    </span>
                    <span className={cn(ROW_CONTROL, "flex justify-end")}>
                      <Switch
                        size="sm"
                        aria-label={`${key.name} enabled`}
                        checked={key.enabled && !dead}
                        disabled={dead || pending !== null}
                        onCheckedChange={(enabled) =>
                          void run(key.id, () => setKeyEnabled(key.id, enabled))
                        }
                      />
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
}
