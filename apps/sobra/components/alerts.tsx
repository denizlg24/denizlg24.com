"use client";

import { useMutation } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";

import { write } from "@/lib/client/api";
import { when } from "@/lib/client/dates";
import { useAlerts } from "@/lib/client/queries";
import { useHydrated } from "@/lib/client/use-hydrated";
import { Empty, Waiting } from "./ui";

export function Alerts() {
  const { data, error, refetch } = useAlerts();
  const hydrated = useHydrated();
  // Read as soon as they are seen, yet still marked new until the page is left.
  const [fresh, setFresh] = useState<readonly string[]>([]);
  const { mutate } = useMutation({
    mutationFn: (ids: string[]) => write("alerts", "POST", { ids }),
  });
  useEffect(() => {
    const unread = (data ?? []).flatMap((alert) =>
      alert.read ? [] : [alert.id],
    );
    const unseen = unread.filter((id) => !fresh.includes(id));
    if (unseen.length === 0) return;
    setFresh([...fresh, ...unseen]);
    mutate(unseen);
  }, [data, fresh, mutate]);

  if (!data) return <Waiting error={error} retry={() => void refetch()} />;
  return (
    <div className="max-w-3xl">
      <h1 className="mb-4 text-[26px] font-bold tracking-[-0.02em] max-md:sr-only">
        Alerts
      </h1>
      {data.length === 0 ? (
        <Empty>No alerts</Empty>
      ) : (
        <ul>
          {data.map((alert) => {
            const isNew = !alert.read || fresh.includes(alert.id);
            return (
              <li key={alert.id} className="border-t border-line last:border-b">
                <Link
                  href={alert.href}
                  className="flex items-baseline justify-between gap-5 py-3.5 hover:bg-surface"
                >
                  <span className={alert.resolved ? "text-muted" : ""}>
                    <span
                      className={`text-[17px] ${isNew ? "font-bold" : "font-medium"}`}
                    >
                      {alert.title}
                    </span>
                    <span className="block text-[15px] text-muted">
                      {alert.body}
                    </span>
                  </span>
                  <span className="shrink-0 text-right text-sm text-muted">
                    {hydrated ? when(alert.createdAt) : ""}
                    {isNew ? (
                      <span className="block font-bold text-over">New</span>
                    ) : alert.resolved ? (
                      <span className="block">Settled</span>
                    ) : null}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
