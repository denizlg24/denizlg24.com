"use client";

import {
  type ComponentType,
  createContext,
  type ReactNode,
  useContext,
} from "react";

export interface VivadoRequestOptions {
  signal?: AbortSignal;
}

/** Paths are relative to the vivado API root; every call throws on failure. */
export interface VivadoClient {
  get<T>(path: string, options?: VivadoRequestOptions): Promise<T>;
  post<T>(
    path: string,
    body?: unknown,
    options?: VivadoRequestOptions,
  ): Promise<T>;
  put<T>(
    path: string,
    body?: unknown,
    options?: VivadoRequestOptions,
  ): Promise<T>;
  patch<T>(
    path: string,
    body?: unknown,
    options?: VivadoRequestOptions,
  ): Promise<T>;
  del<T>(path: string, options?: VivadoRequestOptions): Promise<T>;
  raw(path: string, options?: VivadoRequestOptions): Promise<Response>;
  /** Sends the file as the raw request body. */
  uploadFile<T>(
    path: string,
    file: File,
    options: VivadoRequestOptions & { method: "PUT" },
  ): Promise<T>;
}

export interface VivadoRoutes {
  root: string;
  newProject: string;
  project: (projectId: string) => string;
  job: (jobId: string) => string;
  /** Without an id, the most recent terminal. */
  terminals: (terminalId?: string) => string;
}

export interface FrameTab {
  value: string;
  label: string;
  count?: number;
}

export interface FrameProps {
  title: ReactNode;
  icon?: ReactNode;
  crumbs?: readonly { label: string; href: string }[];
  /** A quiet row under the title. Left out when `bleed`. */
  meta?: ReactNode;
  actions?: ReactNode;
  tabs?: {
    items: readonly FrameTab[];
    value: string;
    onChange: (value: string) => void;
  };
  width?: "narrow" | "wide";
  /** The children own the whole area and scroll themselves. */
  bleed?: boolean;
  children: ReactNode;
}

export interface VivadoHost {
  client: VivadoClient;
  routes: VivadoRoutes;
  Frame: ComponentType<FrameProps>;
  copyText: (text: string) => Promise<void>;
  downloadFile: (filename: string, data: Blob) => Promise<void>;
  openExternal: (url: string) => void | Promise<void>;
}

const VivadoHostContext = createContext<VivadoHost | null>(null);

export function VivadoHostProvider({
  host,
  children,
}: {
  host: VivadoHost;
  children: ReactNode;
}) {
  return (
    <VivadoHostContext.Provider value={host}>
      {children}
    </VivadoHostContext.Provider>
  );
}

export function useVivado(): VivadoHost {
  const host = useContext(VivadoHostContext);
  if (!host) throw new Error("useVivado needs a VivadoHostProvider");
  return host;
}
