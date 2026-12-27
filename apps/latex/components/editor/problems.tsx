"use client";

import { useState } from "react";

import type { BuildState } from "@/lib/compile/use-build";

/** What stopped the last build, and the way to it. */
export function Problems({
  build,
  onGo,
}: {
  build: BuildState;
  onGo: (path: string, line: number) => void;
}) {
  const [log, setLog] = useState(false);
  const { latest, problem } = build;
  if (problem)
    return (
      <div className="problems" role="alert">
        <p>{problem}</p>
      </div>
    );
  if (!latest || latest.ok) return null;
  const found = latest.diagnostics;
  return (
    <div className="problems" role="alert">
      <div className="row">
        <strong className="grow">
          {found.length > 1
            ? `${found.length} errors. Start with the first.`
            : "It did not typeset"}
        </strong>
        <button
          type="button"
          className="quiet-button"
          aria-expanded={log}
          onClick={() => setLog(!log)}
        >
          {log ? "Hide the log" : "Log"}
        </button>
      </div>
      <ul>
        {found.slice(0, 20).map((entry) => {
          const { file, line } = entry;
          const where = [file, line].filter(Boolean).join(":");
          return (
            <li key={`${where} ${entry.message}`}>
              <button
                type="button"
                disabled={!file || !line}
                onClick={() => file && line && onGo(file, line)}
              >
                {entry.message}
                {where && <small>{where}</small>}
              </button>
            </li>
          );
        })}
      </ul>
      {(log || !found.length) && <pre>{latest.log.trim()}</pre>}
    </div>
  );
}
