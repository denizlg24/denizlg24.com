"use client";

import { FilterBar } from "@repo/console/filter-bar";
import { EmptyLine, ROW_LINK } from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import {
  formatSort,
  parseSort,
  sortRows,
  toggleSort,
} from "@repo/console/sort";
import { LABEL_CLASS, SortHeader } from "@repo/console/sort-header";
import { useUrlState } from "@repo/console/use-url-state";
import { cn } from "@repo/ui/utils";
import Link from "next/link";
import type { DatasetRow } from "@/lib/datasets";
import { count } from "@/lib/format";
import { head, row, TR } from "./table";
import { Ago } from "./time";

const SORTS = ["name", "items", "runs", "updated"] as const;
type Sort = (typeof SORTS)[number];
const COLUMNS =
  "grid-cols-[minmax(0,1fr)_4rem_3.5rem_4rem] sm:grid-cols-[minmax(0,1fr)_5rem_6rem_5rem_5rem]";

export function DatasetsView({ datasets }: { datasets: DatasetRow[] }) {
  const url = useUrlState();
  const query = url.get("q");
  const has = url.getAll("runs");
  const sort = parseSort<Sort>(url.get("sort"), SORTS, {
    key: "name",
    desc: false,
  });
  const shown = sortRows(
    datasets.filter(
      (dataset) =>
        (has.length === 0 || has.includes(dataset.runs > 0 ? "yes" : "no")) &&
        matchesQuery(query, [dataset.name, dataset.description]),
    ),
    sort,
    (dataset, by) => (by === "updated" ? dataset.updatedAt : dataset[by]),
  );
  const header = (column: Sort, label: string) => (
    <SortHeader
      column={column}
      sort={sort}
      align={column === "name" ? "start" : "end"}
      onSort={(key) =>
        url.set({
          sort: formatSort(toggleSort(sort, key, ["items", "runs", "updated"])),
        })
      }
    >
      {label}
    </SortHeader>
  );
  return (
    <>
      <FilterBar
        primary
        query={query}
        onQueryChange={(value) => url.set({ q: value })}
        placeholder="Name or description"
        shown={shown.length}
        total={datasets.length}
        facets={[
          {
            key: "runs",
            label: "Evals",
            options: [
              { value: "yes", label: "Evaluated" },
              { value: "no", label: "Never" },
            ],
            selected: has,
            onChange: (value) => url.set({ runs: value }),
          },
        ]}
      />
      {shown.length === 0 ? (
        <EmptyLine
          label={datasets.length === 0 ? "No datasets" : "No matches"}
        />
      ) : (
        <div>
          <div className={head(COLUMNS)}>
            {header("name", "Dataset")}
            {header("items", "Items")}
            <span className={cn(LABEL_CLASS, "hidden text-right sm:block")}>
              Expected
            </span>
            {header("runs", "Evals")}
            {header("updated", "Changed")}
          </div>
          <ul>
            {shown.map((dataset) => (
              <li key={dataset.id} className={TR}>
                <div
                  className={row(
                    COLUMNS,
                    "min-h-11 text-xs text-muted-foreground",
                  )}
                >
                  <span className="flex min-w-0 flex-col">
                    <Link href={`/datasets/${dataset.id}`} className={ROW_LINK}>
                      {dataset.name}
                    </Link>
                    {dataset.description ? (
                      <span className="truncate">{dataset.description}</span>
                    ) : null}
                  </span>
                  <span className="text-right tabular-nums text-accent-strong">
                    {count(dataset.items)}
                  </span>
                  <span className="hidden text-right tabular-nums sm:block">
                    {count(dataset.expected)}
                  </span>
                  <span className="text-right tabular-nums">
                    {dataset.runs}
                  </span>
                  <span className="text-right">
                    <Ago at={dataset.updatedAt} />
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
