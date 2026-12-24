import { RETIRED_BACKUP_JOBS, type Service } from "./model";

const definitions = [
  ["cloud", "Cloud", "Applications", "Your projects and databases."],
  ["forge", "Forge", "Applications", "Builds, deployments, and hosted apps."],
  ["storage", "Storage", "Applications", "Files, folders, and sharing."],
  [
    "web",
    "denizlg24.com",
    "Applications",
    "The website and personal workspace.",
  ],
  ["macros", "Macros", "Applications", "Meals and nutrition tracking."],
  ["envoy", "Envoy", "Applications", "Encrypted environment synchronization."],
  ["auth", "Sign-in", "Applications", "Sign-in, consent, and OAuth clients."],
  ["mcp", "MCP", "Applications", "The MCP server and its service client."],
  ["stockwatcher", "Stockwatcher", "Applications", "Market data and research."],
  [
    "stockwatcher-worker",
    "Stockwatcher worker",
    "Applications",
    "Background research and data jobs.",
  ],
  ["stream", "Stream", "Applications", "The film and series catalogue."],
  ["nutrition", "Nutrition", "Applications", "The food catalogue API."],
  [
    "macros-admin",
    "Macros admin",
    "Applications",
    "Moderation of shared foods.",
  ],
  [
    "macros-vision",
    "Macros vision",
    "Applications",
    "Label reading and food recognition.",
  ],
  [
    "llm-gateway",
    "LLM gateway",
    "AI",
    "The API in front of the local language model.",
  ],
  ["llm-engine", "LLM engine", "AI", "The local language model."],
  ["ai-gateway", "AI gateway", "AI", "Traces, keys, limits, and evaluations."],
  ["speech", "Speech", "AI", "Transcription, synthesis, and voice."],
  ["browser", "Agent browser", "AI", "The browser agents drive."],
  ["sandbox", "Code sandbox", "AI", "Isolated code execution for agents."],
  [
    "email-classifier",
    "Email classifier",
    "AI",
    "Sorting incoming mail for triage.",
  ],
  [
    "api",
    "Cloud API",
    "Infrastructure",
    "The API connecting Cloud, Forge, and Storage.",
  ],
  [
    "deep-health",
    "Deep health",
    "Infrastructure",
    "End-to-end transactions across core dependencies.",
  ],
  ["postgres", "PostgreSQL", "Data & storage", "Database transaction checks."],
  [
    "mongodb",
    "MongoDB",
    "Data & storage",
    "Document write, read, and delete checks.",
  ],
  ["redis", "Redis", "Data & storage", "Cache write, read, and delete checks."],
  [
    "posix",
    "File storage",
    "Data & storage",
    "Filesystem write, read, and cleanup checks.",
  ],
  [
    "objectStorage",
    "Object storage",
    "Data & storage",
    "Object storage write, read, and cleanup checks.",
  ],
  [
    "storageProtocol",
    "Storage protocol",
    "Data & storage",
    "Authenticated storage operations.",
  ],
  ["search", "Search", "Data & storage", "Indexing and retrieval checks."],
  [
    "meilisearch",
    "Meilisearch",
    "Infrastructure",
    "The full-text search engine.",
  ],
  [
    "mongot",
    "MongoDB search",
    "Infrastructure",
    "The database search sidecar.",
  ],
  ["disk", "Disk health", "Infrastructure", "Available disks and free space."],
  [
    "tunnel",
    "Network tunnel",
    "Infrastructure",
    "Connectivity to the home infrastructure.",
  ],
  [
    "edge",
    "Web edge",
    "Infrastructure",
    "The proxy routing traffic to every hosted app.",
  ],
  ["scheduler", "Scheduler", "Infrastructure", "Scheduled jobs."],
  ["smb", "Network drives", "Data & storage", "Storage mounted as a drive."],
  [
    "deploy-agent",
    "Deployment engine",
    "Infrastructure",
    "Docker, build capacity, and deployment host health.",
  ],
] as const;
export const catalog: Service[] = definitions.map(
  ([id, name, group, description]) => ({
    id,
    name,
    group,
    description,
    status: "unknown",
    checkedAt: null,
    latencyMs: null,
    evidence: [],
  }),
);
export const groups = [
  "Applications",
  "AI",
  "Data & storage",
  "Infrastructure",
  "Other services",
];
export const appOrigins: Record<string, string> = {
  cloud: "https://cloud.denizlg24.com",
  forge: "https://forge.denizlg24.com",
  storage: "https://storage.denizlg24.com",
  web: "https://denizlg24.com",
  macros: "https://macros.denizlg24.com",
  envoy: "https://envoy.denizlg24.com",
  auth: "https://auth.denizlg24.com",
  mcp: "https://mcp.denizlg24.com",
  stockwatcher: "https://stockwatcher.denizlg24.com",
  "stockwatcher-worker": "https://stockwatcher-worker.denizlg24.com",
  stream: "https://stream.denizlg24.com",
  nutrition: "https://nutrition.denizlg24.com",
  "macros-admin": "https://macros-admin.denizlg24.com",
  "macros-vision": "https://macros-vision.denizlg24.com",
  "llm-gateway": "https://llms.denizlg24.com",
  "ai-gateway": "https://ai-gateway.denizlg24.com",
  speech: "https://speech.denizlg24.com",
  browser: "https://browser.denizlg24.com",
  sandbox: "https://sandbox.denizlg24.com",
  "email-classifier": "https://classifier.denizlg24.com",
};
/** Health routes that are not `/healthz`. */
export const healthPaths: Readonly<Record<string, string>> = {
  stockwatcher: "/api/health",
  nutrition: "/health",
  "llm-engine": "/health",
};
/** Reachable only on Forge's container network, so never a public origin. */
export const internalOrigins: Readonly<Record<string, string>> = {
  "llm-engine": "http://llm:8080",
};
export const drJobs = [
  {
    id: "dr:pi:backup",
    name: "Databases & files · backup & verification",
    profile: "pi",
    job: "backup",
  },
  {
    id: "dr:forge:backup",
    name: "Deployments · backup & verification",
    profile: "forge",
    job: "backup",
  },
  {
    id: "dr:pi:offsite",
    name: "Databases & files · recovery drive copy",
    profile: "pi",
    job: "offsite",
  },
  {
    id: "dr:forge:offsite",
    name: "Deployments · recovery drive copy",
    profile: "forge",
    job: "offsite",
  },
] as const;

export function isRetiredBackupJob(job: string | undefined) {
  return RETIRED_BACKUP_JOBS.some((retired) => retired === job);
}
