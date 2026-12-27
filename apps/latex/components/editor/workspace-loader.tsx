"use client";

import dynamic from "next/dynamic";

/** The document lives in the browser, so nothing of it is drawn on the server. */
export const WorkspaceLoader = dynamic(
  () => import("./workspace").then((module) => module.Workspace),
  { ssr: false, loading: () => <div className="workspace opening" /> },
);
