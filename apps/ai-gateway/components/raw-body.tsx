"use client";

import { ConsoleSection } from "@repo/console/page";
import { ChoiceGroup } from "@repo/console/settings";
import type { JsonValue } from "@repo/llm-core/schema";
import { Button } from "@repo/ui/button";
import { CopyButton } from "@repo/ui/copy-button";
import { Skeleton } from "@repo/ui/skeleton";
import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { JsonView } from "./json-view";

type View = "none" | "request" | "response";

/** The stored bodies, fetched only when one is opened. */
export function RawBody({
  traceId,
  hasResponse,
}: {
  traceId: string;
  hasResponse: boolean;
}) {
  const [view, setView] = useState<View>("none");
  const [bodies, setBodies] = useState<Partial<Record<View, JsonValue>>>({});
  const [failed, setFailed] = useState(false);
  const value = bodies[view];

  useEffect(() => {
    if (view === "none" || value !== undefined) return;
    const controller = new AbortController();
    setFailed(false);
    fetch(`/api/traces/${traceId}/payload?part=${view}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const body: JsonValue = await response.json();
        setBodies((current) => ({ ...current, [view]: body }));
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [traceId, view, value]);

  return (
    <ConsoleSection
      label="Raw"
      actions={
        <>
          <ChoiceGroup<View>
            name="raw"
            label="Body"
            value={view}
            options={[
              { value: "none", label: "Hide" },
              { value: "request", label: "Request" },
              ...(hasResponse
                ? [{ value: "response" as const, label: "Response" }]
                : []),
            ]}
            onChange={setView}
          />
          {view === "none" || value === undefined ? null : (
            <>
              <CopyButton
                value={JSON.stringify(value, null, 2)}
                label={`Copy the ${view}`}
              />
              <Button asChild variant="ghost" size="icon-sm">
                <a
                  href={`/api/traces/${traceId}/payload?part=${view}&download`}
                  aria-label={`Download the ${view}`}
                >
                  <Download />
                </a>
              </Button>
            </>
          )}
        </>
      }
    >
      {view === "none" ? null : failed ? (
        <p role="alert" className="text-xs text-status-critical">
          Did not load
        </p>
      ) : value === undefined ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton
              key={index}
              className="h-3"
              style={{ width: `${30 + ((index * 23) % 50)}%` }}
            />
          ))}
        </div>
      ) : (
        <JsonView value={value} />
      )}
    </ConsoleSection>
  );
}
