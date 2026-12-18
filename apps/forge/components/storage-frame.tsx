"use client";

import { formatBytes } from "@repo/cloud-ui/format";
import { ConsolePage, ConsoleTabs, ConsoleTitle } from "@repo/console/page";
import type { ReactNode } from "react";
import { MetaList } from "@/components/marks";
import {
  ALL,
  agentQuery,
  LIVE_MS,
  SLOW_MS,
  storageStatsQuery,
} from "@/lib/queries";
import { useQuery } from "@/lib/query";

export function StorageFrame({ children }: { children: ReactNode }) {
  const agent = useQuery(agentQuery, ALL, { intervalMs: LIVE_MS });
  const stats = useQuery(storageStatsQuery, ALL, { intervalMs: SLOW_MS });
  const filesystems = agent.data?.agent?.host.filesystems ?? [];
  const total = filesystems.reduce(
    (sum, filesystem) => sum + filesystem.totalBytes,
    0,
  );
  const free = filesystems.reduce(
    (sum, filesystem) => sum + filesystem.freeBytes,
    0,
  );
  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        title="Storage"
        meta={
          <MetaList
            items={[
              filesystems.length > 0 ? (
                <span key="disks">
                  {filesystems.length} filesystems · {formatBytes(free)} free of{" "}
                  {formatBytes(total)}
                </span>
              ) : null,
              stats.data ? (
                <span key="files">
                  {stats.data.files.count.toLocaleString()} family files ·{" "}
                  {formatBytes(stats.data.files.totalSizeBytes)}
                </span>
              ) : null,
            ]}
          />
        }
      />
      <ConsoleTabs
        tabs={[
          { href: "/storage", label: "Disks", exact: true },
          { href: "/storage/files", label: "Family files" },
          { href: "/storage/tiering", label: "Tiering" },
        ]}
      />
      {children}
    </ConsolePage>
  );
}
