"use client";

import type { HostJobList } from "@repo/schemas/cloud";
import { useState } from "react";
import { hasActiveJob, JOB_PAGE } from "./job-list";
import { jobsKey, jobsQuery } from "./queries";
import { useLiveQuery, useQuery } from "./query";

export const ACTIVE_MS = 3_000;
export const IDLE_MS = 15_000;

const cadence = (list: HostJobList | undefined) =>
  hasActiveJob(list?.jobs) ? ACTIVE_MS : IDLE_MS;

/** Jobs of one workspace, or of all, with older ones on request. */
export function useJobPages(workspaceId = "") {
  const [pages, setPages] = useState(1);
  const list = useLiveQuery(jobsQuery, jobsKey(pages, workspaceId), cadence);
  // What was on screen stays there while a longer list loads.
  const shorter = useQuery(
    jobsQuery,
    pages > 1 ? jobsKey(pages - 1, workspaceId) : null,
  );
  const data = list.data ?? shorter.data;
  return {
    jobs: data?.jobs,
    total: data?.total ?? 0,
    error: list.error,
    reload: list.reload,
    loadingMore: list.loading && data !== undefined,
    loadMore:
      data && data.total > pages * JOB_PAGE
        ? () => setPages((current) => current + 1)
        : null,
  };
}
