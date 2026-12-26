import type { ReactNode } from "react";
import { Empty, Failure, Loading } from "@/components/shared";
import type { UniverseData, useUniverse } from "./use-universe";

const stamp = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const when = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : stamp.format(date);
};

export function UniverseSource({
  data,
  children,
}: {
  data: Pick<UniverseData, "source" | "asOf" | "fetchedAt" | "stale">;
  children?: ReactNode;
}) {
  return (
    <p className="term-source">
      {data.source} · market caps in USD
      {data.asOf ? ` · as of ${when(data.asOf)}` : ""} · fetched{" "}
      {stamp.format(data.fetchedAt)}
      {data.stale ? <strong> · stale: the last refresh failed</strong> : null}
      {children ? <> · {children}</> : null}
    </p>
  );
}

/** The snapshot, or what is keeping it: loading, still being built, or failed. */
export function UniverseGate({
  state,
  children,
}: {
  state: ReturnType<typeof useUniverse>;
  children: (data: UniverseData) => ReactNode;
}) {
  if (state.data) return children(state.data);
  if (state.building)
    return (
      <Empty title="The stock universe is still being built">
        {state.error?.message} This page checks again every 20 seconds.
      </Empty>
    );
  if (state.error) return <Failure error={state.error} retry={state.retry} />;
  return <Loading message="Loading the stock universe" />;
}
