"use client";

import { ThemeToggle } from "@repo/cloud-ui/theme";
import type { NavSection, PaletteCommand } from "@repo/console/nav";
import { ConsoleShell } from "@repo/console/shell";
import { isHostJobActive } from "@repo/schemas/cloud";
import { openTerminal } from "@repo/vivado-ui/terminals";
import {
  Activity,
  ArrowUpRight,
  BellRing,
  Boxes,
  CalendarClock,
  ChartLine,
  CircuitBoard,
  Container,
  Cpu,
  Database,
  Gauge,
  HardDrive,
  HeartPulse,
  Hourglass,
  Network,
  Play,
  Plus,
  ScrollText,
  SquareTerminal,
  Users,
} from "lucide-react";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { useSession } from "@/components/session-provider";
import { runTask } from "@/components/tasks/actions";
import { errorMessage } from "@/lib/api";
import {
  containerCondition,
  mergeContainers,
  needsAttention,
} from "@/lib/containers";
import { ENGINES } from "@/lib/engines";
import { AUTH_APP_URL, CLOUD_URL } from "@/lib/env";
import {
  areaLabel,
  healthRowsFromChecks,
  healthRowsFromSnapshot,
} from "@/lib/health";
import { jobRoutes } from "@/lib/host-jobs";
import { jobTitle } from "@/lib/job-format";
import { networkFindings } from "@/lib/network";
import { alertSeverity, isFiring, STARTER_QUERIES } from "@/lib/observability";
import {
  ALL,
  agentQuery,
  alertsQuery,
  checksQuery,
  jobsKey,
  jobsOverviewQuery,
  jobsQuery,
  LIVE_MS,
  networkQuery,
  platformContainersQuery,
  SLOW_MS,
  snapshotQuery,
  tasksQuery,
  vivadoOverviewQuery,
  vivadoProjectsQuery,
} from "@/lib/queries";
import { useQuery } from "@/lib/query";
import {
  DISRUPTIVE_TASK_TYPES,
  isListedTask,
  latestRunByTask,
  TASK_TYPE_META,
} from "@/lib/tasks";
import { vivadoClient, vivadoRoutes } from "@/lib/vivado";
import { JOB_TONE } from "./jobs/marks";
import { CHECK_TONE, CONDITION_TONE, Dot, RUN_TONE } from "./marks";

function Badge({ count }: { count: number }) {
  if (count === 0) return null;
  return <span className="text-status-critical">{count}</span>;
}

function SourceBanner({
  agentError,
  sentinelError,
}: {
  agentError: string | null;
  sentinelError: string | null;
}) {
  const lines = [
    agentError ? { source: "Host agent", error: agentError } : null,
    sentinelError ? { source: "Health sentinel", error: sentinelError } : null,
  ].filter((line) => line !== null);
  if (lines.length === 0) return null;
  return (
    <div
      role="status"
      className="flex flex-col gap-0.5 border-b border-status-warning/40 bg-status-warning/10 px-4 py-1.5 text-xs text-accent-strong md:px-8"
    >
      {lines.map((line) => (
        <span key={line.source} className="flex min-w-0 items-center gap-2">
          <span className="size-1.5 shrink-0 rounded-full bg-status-warning" />
          <span className="shrink-0">{line.source} unreachable</span>
          <span className="truncate font-mono text-[11px] text-muted-foreground">
            {line.error}
          </span>
        </span>
      ))}
    </div>
  );
}

function firstLine(message: string | null | undefined): string | null {
  if (!message) return null;
  return message.split("\n")[0]?.slice(0, 160) ?? null;
}

export function ForgeShell({ children }: { children: ReactNode }) {
  const { user, signOut } = useSession();
  const router = useRouter();
  const agent = useQuery(agentQuery, ALL, { intervalMs: LIVE_MS });
  const platformContainers = useQuery(platformContainersQuery, ALL, {
    intervalMs: LIVE_MS,
  });
  const snapshot = useQuery(snapshotQuery, ALL, { intervalMs: LIVE_MS });
  const checks = useQuery(checksQuery, ALL, { intervalMs: 30_000 });
  const tasks = useQuery(tasksQuery, ALL, { intervalMs: SLOW_MS });
  const latestRuns = latestRunByTask(tasks.data?.latestRuns ?? []);
  const listedTasks = (tasks.data?.tasks ?? []).filter((task) =>
    isListedTask(task, latestRuns.get(task.id)),
  );
  const failedTasks = listedTasks.filter(
    (task) => task.enabled && latestRuns.get(task.id)?.status === "failed",
  ).length;
  const alerts = useQuery(alertsQuery, ALL, { intervalMs: 30_000 });
  const firing = (alerts.data?.alerts ?? []).filter(isFiring);
  const network = useQuery(networkQuery, ALL, { intervalMs: 60_000 });
  const networkAttention = network.data
    ? networkFindings(network.data).filter((finding) => finding.tone !== "info")
        .length
    : 0;

  const vivado = useQuery(vivadoOverviewQuery, ALL, { intervalMs: LIVE_MS });
  const vivadoProjects = useQuery(vivadoProjectsQuery, ALL, {
    intervalMs: SLOW_MS,
  });

  const jobsOverview = useQuery(jobsOverviewQuery, ALL, {
    intervalMs: LIVE_MS,
  });
  const jobs = useQuery(
    jobsQuery,
    jobsOverview.data &&
      jobsOverview.data.running + jobsOverview.data.queued > 0
      ? jobsKey()
      : null,
    { intervalMs: LIVE_MS },
  );
  const activeJobs = (jobs.data?.jobs ?? []).filter((job) =>
    isHostJobActive(job.status),
  );

  const containers = mergeContainers(
    agent.data?.agent?.containers ?? null,
    platformContainers.data ?? null,
  );
  const healthRows = snapshot.data?.snapshot
    ? healthRowsFromSnapshot(snapshot.data.snapshot)
    : checks.data
      ? healthRowsFromChecks(checks.data)
      : [];
  const failing = healthRows.filter(
    (row) => row.status === "down" || row.status === "degraded",
  ).length;

  const nav: NavSection[] = [
    {
      items: [
        { href: "/", label: "Overview", icon: Gauge, match: "exact" },
        {
          href: "/health",
          label: "Health",
          icon: HeartPulse,
          badge: <Badge count={failing} />,
          keywords: ["sentinel", "checks", "probes", "status"],
        },
        {
          href: "/hardware",
          label: "Hardware",
          icon: Cpu,
          keywords: [
            "disks",
            "smart",
            "nvme",
            "ram",
            "dimm",
            "ups",
            "sensors",
            "nic",
          ],
        },
      ],
    },
    {
      label: "Platform",
      items: [
        {
          href: "/engines",
          label: "Engines",
          icon: Database,
          keywords: ["postgres", "mongo", "redis", "meili", "s3", "databases"],
        },
        {
          href: "/storage",
          label: "Storage",
          icon: HardDrive,
          keywords: ["disks", "filesystems", "files", "buckets", "tiering"],
        },
        {
          href: "/containers",
          label: "Containers",
          icon: Container,
          badge: <Badge count={containers.filter(needsAttention).length} />,
          keywords: ["docker", "apps", "logs"],
        },
        {
          href: "/network",
          label: "Network",
          icon: Network,
          badge: <Badge count={networkAttention} />,
          keywords: [
            "caddy",
            "routes",
            "tunnels",
            "cloudflared",
            "dns",
            "upnp",
            "ports",
            "tailscale",
            "tailnet",
            "interfaces",
            "listeners",
          ],
        },
      ],
    },
    {
      label: "Operations",
      items: [
        {
          href: "/operations",
          label: "Tasks",
          icon: CalendarClock,
          match: "exact",
          badge: <Badge count={failedTasks} />,
          keywords: ["scheduled", "cron", "backups", "runs", "jobs"],
        },
        {
          href: jobRoutes.root,
          label: "Jobs",
          icon: Hourglass,
          badge: jobsOverview.data?.running ? (
            <Dot tone="info" pulse className="block" />
          ) : null,
          keywords: ["queue", "workspaces", "commands", "builds", "proofs"],
        },
        {
          href: "/operations/activity",
          label: "Activity",
          icon: Activity,
          keywords: ["audit", "log", "requests", "events"],
        },
        {
          href: "/terminal",
          label: "Terminal",
          icon: SquareTerminal,
          keywords: ["shell", "tmux", "ssh"],
        },
        {
          href: vivadoRoutes.root,
          label: "Vivado",
          icon: CircuitBoard,
          badge: vivado.data?.queue.running ? (
            <Dot tone="info" pulse className="block" />
          ) : null,
          keywords: [
            "fpga",
            "synthesis",
            "bitstream",
            "verilog",
            "vhdl",
            "xilinx",
          ],
        },
      ],
    },
    {
      label: "Observability",
      items: [
        {
          href: "/observability",
          label: "Metrics",
          icon: ChartLine,
          match: "exact",
          keywords: ["prometheus", "promql", "graph", "explore"],
        },
        {
          href: "/observability/logs",
          label: "Logs",
          icon: ScrollText,
          keywords: ["loki", "logql"],
        },
        {
          href: "/observability/alerts",
          label: "Alerts",
          icon: BellRing,
          badge: <Badge count={firing.length} />,
          keywords: ["alertmanager", "silences", "rules", "targets", "firing"],
        },
      ],
    },
  ];

  const commands: PaletteCommand[] = [
    {
      id: "cloud",
      label: "Open the resource console",
      group: "Actions",
      icon: <ArrowUpRight />,
      keywords: ["cloud", "resources", "groups", "sites", "deployments"],
      onSelect: () => window.location.assign(CLOUD_URL),
    },
    {
      id: "job:new",
      label: "New job",
      group: "Jobs",
      icon: <Plus />,
      keywords: ["new", "job", "run", "command", "bash"],
      href: jobRoutes.new(),
    },
    ...activeJobs.map((job) => ({
      id: `job:${job.id}`,
      label: jobTitle(job),
      group: "Jobs",
      icon: <Dot tone={JOB_TONE[job.status]} />,
      hint: job.workspaceId,
      keywords: [jobTitle(job), job.workspaceId, job.id, job.status],
      href: jobRoutes.job(job.id),
    })),
    {
      id: "vivado:new",
      label: "New project",
      group: "Vivado",
      icon: <Plus />,
      keywords: ["vivado", "fpga", "clone", "repository"],
      href: vivadoRoutes.newProject,
    },
    {
      id: "vivado:shell",
      label: "Open shell",
      group: "Vivado",
      icon: <SquareTerminal />,
      keywords: ["vivado", "fpga", "terminal", "bash"],
      onSelect: () => {
        openTerminal(vivadoClient, { kind: "shell" }).then(
          (terminal) => router.push(vivadoRoutes.terminals(terminal.id)),
          (error: unknown) => toast.error(errorMessage(error)),
        );
      },
    },
    ...(vivadoProjects.data?.projects ?? []).map((project) => ({
      id: `vivado:project:${project.id}`,
      label: project.id,
      group: "Vivado",
      icon: <CircuitBoard />,
      hint: project.design.part ?? undefined,
      keywords: [
        project.id,
        project.design.top ?? "",
        project.git?.remote ?? "",
      ],
      href: vivadoRoutes.project(project.id),
    })),
    ...ENGINES.map((engine) => ({
      id: `engine:${engine.id}`,
      label: engine.label,
      group: "Engines",
      icon: <Database />,
      keywords: [engine.label, engine.id, ...engine.keywords],
      href: `/engines/${engine.id}`,
    })),
    ...containers.map((container) => ({
      id: `container:${container.id}`,
      label: container.name,
      group: "Containers",
      icon: <Dot tone={CONDITION_TONE[containerCondition(container)]} />,
      hint: container.project ?? container.role,
      keywords: [
        container.name,
        container.shortId,
        container.image,
        container.project ?? "",
      ],
      href: `/containers/${encodeURIComponent(container.id)}`,
    })),
    ...listedTasks.flatMap((task) => {
      const run = latestRuns.get(task.id);
      const keywords = [task.name, task.type, TASK_TYPE_META[task.type].label];
      return [
        {
          id: `task:${task.id}`,
          label: task.name,
          group: "Tasks",
          icon: run ? <Dot tone={RUN_TONE[run.status]} /> : <CalendarClock />,
          hint: TASK_TYPE_META[task.type].label,
          keywords,
          href: `/operations/${task.id}`,
        },
        ...(DISRUPTIVE_TASK_TYPES.has(task.type)
          ? []
          : [
              {
                id: `task-run:${task.id}`,
                label: `Run ${task.name}`,
                group: "Run now",
                icon: <Play />,
                keywords: ["run", ...keywords],
                onSelect: () => void runTask(task),
              },
            ]),
      ];
    }),
    ...[...Map.groupBy(firing, (alert) => alert.name)].map(([name, group]) => {
      const first = group[0];
      const critical = group.some(
        (alert) => alertSeverity(alert) === "critical",
      );
      return {
        id: `alert:${name}`,
        label:
          first && first.summary !== name ? `${name} · ${first.summary}` : name,
        group: "Firing alerts",
        icon: <Dot tone={critical ? "critical" : "warning"} />,
        hint:
          group.length > 1
            ? `×${group.length}`
            : (first?.severity ?? undefined),
        keywords: [
          name,
          ...group.flatMap((alert) => [
            alert.summary,
            ...Object.values(alert.labels),
          ]),
        ],
        href: `/observability/alerts?q=${encodeURIComponent(name)}`,
      };
    }),
    ...STARTER_QUERIES.map((starter) => ({
      id: `metric:${starter.id}`,
      label: starter.label,
      group: "Metrics",
      icon: <ChartLine />,
      keywords: [starter.label, starter.query, "promql", "metrics"],
      href: `/observability?query=${encodeURIComponent(starter.query)}`,
    })),
    ...healthRows
      .filter((row) => row.status !== "ok")
      .map((row) => ({
        id: `check:${row.id}`,
        label: row.site ? `${row.site.hostname} ${row.site.probe}` : row.check,
        group: "Checks not OK",
        icon: <Dot tone={CHECK_TONE[row.status]} />,
        hint: areaLabel(row.area),
        keywords: [row.check, row.area, row.message ?? ""],
        href: `/health?status=${row.status}&area=${encodeURIComponent(row.area)}`,
      })),
  ];

  return (
    <ConsoleShell
      brand={{
        name: "deniz",
        product: "forge",
        href: "/",
        mark: (
          <img
            src="/forge-icon.png"
            width={18}
            height={18}
            alt=""
            className="size-full rounded-[4px]"
          />
        ),
      }}
      nav={nav}
      footerNav={[
        {
          href: `${AUTH_APP_URL}/users`,
          label: "Users",
          icon: Users,
          keywords: ["accounts", "family", "auth", "directory"],
        },
        {
          href: CLOUD_URL,
          label: "Resource console",
          icon: Boxes,
          keywords: ["cloud"],
        },
      ]}
      user={{ name: user.username, detail: user.role }}
      onSignOut={() => void signOut()}
      themeToggle={<ThemeToggle />}
      commands={commands}
      banner={
        <SourceBanner
          agentError={
            agent.data && !agent.data.agent
              ? (firstLine(agent.data.errors.agent) ?? "no snapshot")
              : agent.unreachable
                ? null
                : firstLine(agent.error)
          }
          sentinelError={
            snapshot.data?.configured && !snapshot.data.snapshot
              ? firstLine(snapshot.data.error)
              : null
          }
        />
      }
      storageKey="deniz-forge-sidebar"
    >
      {children}
    </ConsoleShell>
  );
}
