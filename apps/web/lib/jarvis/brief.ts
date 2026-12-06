import type { DashboardToday } from "@repo/schemas";
import { getDashboardToday } from "@/lib/dashboard-today";
import { connectDB } from "@/lib/mongodb";
import { AgentMemoryCandidate } from "@/models/AgentMemoryCandidate";
import { EmailTriageModel } from "@/models/EmailTriage";

/** The whole brief gets this long; a source still running is left out. */
export const BRIEF_BUDGET_MS = 4_000;
const URGENT_MAIL_LIMIT = 5;
const AGENDA_LIMIT = 12;
const TODO_LIMIT = 8;
const TODO_TEXT_MAX = 200;
const NOW_PAGE_MAX = 600;

export interface BriefUrgentMail {
  summary: string;
  course?: string;
}

/** Every source is optional: null or empty means it failed or timed out. */
export interface BriefData {
  today: DashboardToday | null;
  urgentMail: BriefUrgentMail[];
  memoryReviews: number | null;
}

function clock(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(new Date(iso));
}

function money(minor: number, currency: string): string {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency,
  }).format(minor / 100);
}

/** Pure: the brief as the plain-text data block the voice model reads. */
export function formatBrief(data: BriefData): string {
  const lines: string[] = [];
  const { today } = data;
  if (today) {
    const zone = today.timeZone;
    if (today.agenda.length === 0) {
      lines.push("Agenda today: nothing scheduled.");
    } else {
      lines.push("Agenda today:");
      for (const item of today.agenda.slice(0, AGENDA_LIMIT)) {
        const when = item.allDay ? "all day" : clock(item.start, zone);
        lines.push(
          `- ${when} ${item.title}${item.place ? ` (${item.place})` : ""}${item.kind === "class" ? " [class]" : ""}`,
        );
      }
    }
    if (today.nextDeadline) {
      const due = today.nextDeadline;
      lines.push(
        `Next deadline: ${due.title} (${due.courseName}), ${due.overdue ? "OVERDUE since" : "due"} ${new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: zone }).format(new Date(due.dueAt))}.`,
      );
    }
    const open = today.board.todos.filter((todo) => !todo.completed);
    if (open.length > 0) {
      lines.push(`Board todos (${open.length} open):`);
      for (const todo of open.slice(0, TODO_LIMIT)) {
        lines.push(`- ${todo.text.slice(0, TODO_TEXT_MAX)}`);
      }
    }
    const { counts } = today;
    const inbox = [
      counts.actionNeeded > 0 ? `${counts.actionNeeded} need action` : "",
      counts.triage > 0 ? `${counts.triage} triage suggestions waiting` : "",
      counts.unreadMail > 0 ? `${counts.unreadMail} unread` : "",
      counts.newContacts > 0 ? `${counts.newContacts} new contacts` : "",
    ].filter(Boolean);
    if (inbox.length > 0) lines.push(`Email: ${inbox.join(", ")}.`);
    if (today.budget) {
      const { budget } = today;
      lines.push(
        `Budget this cycle: spent ${money(budget.spentMinor, budget.currency)} of ${money(budget.plannedMinor, budget.currency)} planned, ${money(budget.availableMinor, budget.currency)} available.`,
      );
    }
    for (const alert of today.alerts.slice(0, 4)) {
      lines.push(`Budget alert (${alert.severity}): ${alert.title}`);
    }
    const troubled = today.resources.filter(
      (resource) => resource.status && resource.status !== "healthy",
    );
    if (troubled.length > 0) {
      lines.push(
        `Infrastructure problems: ${troubled.map((resource) => `${resource.name} ${resource.status}`).join(", ")}.`,
      );
    } else if (today.resources.length > 0) {
      lines.push("Infrastructure: everything healthy.");
    }
    if (today.shift) {
      lines.push(
        `Clocked in at ${today.shift.jobName} since ${clock(today.shift.start, zone)}${today.shift.onBreak ? " (on break)" : ""}.`,
      );
    }
    if (today.now) lines.push(`Now page: ${today.now.slice(0, NOW_PAGE_MAX)}`);
  }
  if (data.urgentMail.length > 0) {
    lines.push("Urgent email:");
    for (const mail of data.urgentMail.slice(0, URGENT_MAIL_LIMIT)) {
      lines.push(`- ${mail.course ? `[${mail.course}] ` : ""}${mail.summary}`);
    }
  }
  if (data.memoryReviews) {
    lines.push(`Memories awaiting review: ${data.memoryReviews}.`);
  }
  return lines.length > 0 ? lines.join("\n") : "No data was reachable.";
}

async function within<T>(
  promise: Promise<T>,
  ms: number,
  fallback: T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  try {
    return await Promise.race([promise.catch(() => fallback), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function urgentMail(): Promise<BriefUrgentMail[]> {
  await connectDB();
  const rows = await EmailTriageModel.find({
    category: "action-needed",
    userStatus: "pending",
  })
    .sort({ triagedAt: -1 })
    .limit(URGENT_MAIL_LIMIT)
    .select("summary matchedCourseName")
    .lean<{ summary?: string; matchedCourseName?: string }[]>();
  return rows.flatMap((row) =>
    row.summary
      ? [
          {
            summary: row.summary,
            ...(row.matchedCourseName ? { course: row.matchedCourseName } : {}),
          },
        ]
      : [],
  );
}

export async function gatherBrief(
  budgetMs = BRIEF_BUDGET_MS,
  now = new Date(),
): Promise<BriefData> {
  const [today, mail, memoryReviews] = await Promise.all([
    within(getDashboardToday(now), budgetMs, null),
    within(urgentMail(), budgetMs, []),
    within(
      connectDB().then(() =>
        AgentMemoryCandidate.countDocuments({ status: "pending" }),
      ),
      budgetMs,
      null,
    ),
  ]);
  return { today, urgentMail: mail, memoryReviews };
}
