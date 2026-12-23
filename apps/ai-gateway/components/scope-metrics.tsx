import { count } from "@/lib/format";
import { RANGE_MS, type RangeKey, rangeWindow } from "@/lib/range";
import {
  loadErrors,
  loadSeries,
  loadTopKeys,
  loadTopModels,
  loadTotals,
  type Scope,
} from "@/lib/stats";
import { TotalFigures, TrafficCharts } from "./metrics";
import { RankedList } from "./ranked";

/** The overview's figures and charts for one key or one model. */
export async function ScopeMetrics({
  scope,
  range,
  now,
  drill,
}: {
  scope: Scope;
  range: RangeKey;
  now: number;
  drill: Record<string, string>;
}) {
  const from = now - RANGE_MS[range];
  const window = rangeWindow(range, now);
  const byKey = scope.keyId === undefined;
  const [totals, before, points, ranked, errors] = await Promise.all([
    loadTotals(scope, from, now),
    loadTotals(scope, from - RANGE_MS[range], from),
    loadSeries(scope, window),
    byKey ? loadTopKeys(scope, from, now) : loadTopModels(scope, from, now),
    loadErrors(scope, from, now),
  ]);
  const base = new URLSearchParams({ range, ...drill }).toString();
  return (
    <>
      <TotalFigures now={totals} before={before} />
      <TrafficCharts points={points} bucket={window.bucket} drill={drill} />
      <div className="grid gap-x-10 gap-y-8 lg:grid-cols-2">
        <RankedList
          label={byKey ? "Keys" : "Models"}
          columns={["Tokens", "Reqs"]}
          rows={ranked.map((entry) => ({
            key: entry.id ?? entry.label,
            label: entry.label,
            href: byKey
              ? entry.id
                ? `/keys/${entry.id}`
                : `/traces?${base}`
              : `/models/${encodeURIComponent(entry.label)}`,
            weight: entry.tokens,
            value: count(entry.tokens),
            second: count(entry.requests),
          }))}
        />
        <RankedList
          label="Errors"
          columns={["Reqs"]}
          rows={errors.map((error) => ({
            key: `${error.type}:${error.status}`,
            label: error.type,
            mono: true,
            href: `/traces?${base}&error=${encodeURIComponent(error.type)}`,
            detail: error.message,
            weight: error.requests,
            value: count(error.requests),
          }))}
        />
      </div>
    </>
  );
}
