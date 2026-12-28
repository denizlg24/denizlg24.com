import { z } from "zod";

import type { Job } from "./choice";

export const OLLAMA_URL = "http://localhost:11434";

/**
 * Small enough for a laptop. The assistant's can call its tools; the ones for
 * completions answer at once, because they do not think first.
 */
export const SUGGESTED_LOCAL: Record<
  Job,
  { id: string; size: string; needs: string }[]
> = {
  assistant: [
    { id: "qwen3:4b", size: "2.5 GB", needs: "8 GB of memory" },
    { id: "qwen3:8b", size: "5.2 GB", needs: "16 GB of memory" },
    { id: "gpt-oss:20b", size: "14 GB", needs: "24 GB of memory" },
  ],
  completions: [
    { id: "qwen2.5-coder:1.5b", size: "1.0 GB", needs: "4 GB of memory" },
    { id: "qwen2.5-coder:3b", size: "1.9 GB", needs: "8 GB of memory" },
  ],
};

export type OllamaState =
  /** This browser never lets a website talk to the computer it runs on. */
  | { kind: "blocked" }
  /** The person, or their company, told the browser not to allow it. */
  | { kind: "denied" }
  | { kind: "absent" }
  /** Running, but it does not accept requests from this address. */
  | { kind: "closed" }
  | { kind: "empty"; version: string }
  | { kind: "ready"; version: string; models: LocalModel[] };

export interface LocalModel {
  id: string;
  size: number;
}

const tagsSchema = z.object({
  models: z.array(z.object({ name: z.string(), size: z.number().catch(0) })),
});

function browserBlocksLocalhost(): boolean {
  const { userAgent } = navigator;
  const safari =
    /safari/i.test(userAgent) && !/chrom|edg|android/i.test(userAgent);
  return location.protocol === "https:" && safari;
}

declare global {
  interface Permissions {
    query(descriptor: {
      name: "loopback-network" | "local-network-access";
    }): Promise<PermissionStatus>;
  }
}

/** Chrome asks before a website may reach the computer it runs on. */
async function localPermission(): Promise<PermissionState> {
  for (const name of ["loopback-network", "local-network-access"] as const)
    try {
      return (await navigator.permissions.query({ name })).state;
    } catch {
      // Not a permission this browser knows.
    }
  return "granted";
}

/**
 * Tells the three failures apart, because each has a different fix. A request
 * without CORS succeeds, unreadably, whenever something is listening; so if
 * that works and the readable one does not, only the permission is missing.
 */
export async function findOllama(): Promise<OllamaState> {
  const permission = await localPermission();
  if (permission === "denied") return { kind: "denied" };
  // Long enough to read the browser's question and answer it.
  const patience = permission === "prompt" ? 120_000 : 2_500;
  const quick = () => AbortSignal.timeout(patience);
  try {
    const response = await fetch(`${OLLAMA_URL}/api/version`, {
      signal: quick(),
    });
    if (!response.ok) return { kind: "closed" };
    const { version } = z
      .object({ version: z.string() })
      .parse(await response.json());
    const tags = await fetch(`${OLLAMA_URL}/api/tags`, { signal: quick() });
    const { models } = tagsSchema.parse(await tags.json());
    const usable = models
      .filter((model) => !/embed/i.test(model.name))
      .map((model) => ({ id: model.name, size: model.size }));
    return usable.length
      ? { kind: "ready", version, models: usable }
      : { kind: "empty", version };
  } catch {
    try {
      await fetch(`${OLLAMA_URL}/api/version`, {
        mode: "no-cors",
        signal: quick(),
      });
      return { kind: "closed" };
    } catch {
      return { kind: browserBlocksLocalhost() ? "blocked" : "absent" };
    }
  }
}

const progressSchema = z.object({
  status: z.string().optional(),
  error: z.string().optional(),
  total: z.number().optional(),
  completed: z.number().optional(),
});

/** Downloads a model through the person's own Ollama, reporting 0 to 1. */
export async function pullModel(
  id: string,
  onProgress: (share: number, status: string) => void,
  signal: AbortSignal,
): Promise<void> {
  const response = await fetch(`${OLLAMA_URL}/api/pull`, {
    method: "POST",
    body: JSON.stringify({ model: id, stream: true }),
    signal,
  });
  if (!response.ok || !response.body)
    throw new Error("Ollama could not start the download");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const lines = (rest + value).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const step = progressSchema.parse(JSON.parse(line));
      if (step.error) throw new Error(step.error);
      onProgress(
        step.total ? (step.completed ?? 0) / step.total : 0,
        step.status ?? "",
      );
    }
  }
}

export type System = "mac" | "windows" | "linux";

export function currentSystem(): System {
  const { userAgent } = navigator;
  if (/windows/i.test(userAgent)) return "windows";
  return /mac/i.test(userAgent) ? "mac" : "linux";
}

/** The one command that lets this site talk to Ollama, for each system. */
export function allowCommand(system: System, origin: string): string {
  switch (system) {
    case "mac":
      return `launchctl setenv OLLAMA_ORIGINS "${origin}"`;
    case "windows":
      return `setx OLLAMA_ORIGINS "${origin}"`;
    case "linux":
      return `sudo mkdir -p /etc/systemd/system/ollama.service.d && printf '[Service]\\nEnvironment="OLLAMA_ORIGINS=${origin}"\\n' | sudo tee /etc/systemd/system/ollama.service.d/origins.conf && sudo systemctl daemon-reload && sudo systemctl restart ollama`;
  }
}
