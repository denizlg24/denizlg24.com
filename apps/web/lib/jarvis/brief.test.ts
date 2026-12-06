import { describe, expect, mock, test } from "bun:test";
import type { DashboardAgendaItem, DashboardToday } from "@repo/schemas";

process.env.MONGODB_URI ??= "mongodb://127.0.0.1:27017/test";
process.env.MONGO_RESOURCE_URI ??= "mongodb://127.0.0.1:27017/test-resources";
process.env.AI_GATEWAY_API_KEY ??= "test-gateway-key";
process.env.RESEND_API_KEY ??= "test-resend-key";

mock.module("server-only", () => ({}));
mock.module("@/lib/mongodb", () => ({ connectDB: async () => {} }));

const { formatBrief } = await import("./brief");
type BriefData = Parameters<typeof formatBrief>[0];
type BriefUrgentMail = BriefData["urgentMail"][number];

// Europe/Lisbon in December is UTC+0, so a UTC instant reads the same wall
// clock whichever zone the formatter picks.
const ZONE = "Europe/Lisbon";

function agendaItem(
  overrides: Partial<DashboardAgendaItem> & Pick<DashboardAgendaItem, "id">,
): DashboardAgendaItem {
  return {
    kind: "event",
    title: "Untitled",
    start: "2026-12-07T09:00:00.000Z",
    end: null,
    allDay: false,
    ...overrides,
  };
}

function emptyToday(overrides: Partial<DashboardToday> = {}): DashboardToday {
  return {
    generatedAt: "2026-12-07T06:30:00.000Z",
    day: "2026-12-07",
    timeZone: ZONE,
    agenda: [],
    counts: {
      triage: 0,
      actionNeeded: 0,
      unreadMail: 0,
      newContacts: 0,
      pendingComments: 0,
      budgetAlerts: 0,
    },
    nextDeadline: null,
    budget: null,
    alerts: [],
    resources: [],
    board: { whiteboardId: null, todos: [] },
    now: null,
    shift: null,
    llm: { todayUsd: 0, monthUsd: 0 },
    ...overrides,
  };
}

function brief(overrides: Partial<BriefData> = {}): BriefData {
  return { today: null, urgentMail: [], memoryReviews: null, ...overrides };
}

function linesMatching(text: string, pattern: RegExp): string[] {
  return text.split("\n").filter((line) => pattern.test(line));
}

const NULLISH_TEXT = /\b(undefined|null|NaN)\b/;

describe("formatBrief: agenda", () => {
  test("lists each agenda item's title with its start time", () => {
    const out = formatBrief(
      brief({
        today: emptyToday({
          agenda: [
            agendaItem({
              id: "a",
              title: "Dentist appointment",
              start: "2026-12-07T09:30:00.000Z",
            }),
            agendaItem({
              id: "b",
              kind: "class",
              title: "Distributed Systems lecture",
              start: "2026-12-07T14:15:00.000Z",
              end: "2026-12-07T16:00:00.000Z",
              place: "Room B201",
            }),
          ],
        }),
      }),
    );

    const dentist = linesMatching(out, /Dentist appointment/);
    expect(dentist.length).toBeGreaterThan(0);
    expect(dentist.some((line) => /\b0?9:30\b/.test(line))).toBe(true);

    const lecture = linesMatching(out, /Distributed Systems lecture/);
    expect(lecture.length).toBeGreaterThan(0);
    expect(lecture.some((line) => /\b14:15\b|\b2:15\b/.test(line))).toBe(true);
  });

  test("keeps agenda items in chronological order as given", () => {
    const out = formatBrief(
      brief({
        today: emptyToday({
          agenda: [
            agendaItem({
              id: "a",
              title: "Morning standup",
              start: "2026-12-07T08:00:00.000Z",
            }),
            agendaItem({
              id: "b",
              title: "Evening gym",
              start: "2026-12-07T19:00:00.000Z",
            }),
          ],
        }),
      }),
    );
    expect(out.indexOf("Morning standup")).toBeGreaterThanOrEqual(0);
    expect(out.indexOf("Morning standup")).toBeLessThan(
      out.indexOf("Evening gym"),
    );
  });
});

describe("formatBrief: deadlines, board, mail", () => {
  test("includes the next deadline's title and course", () => {
    const out = formatBrief(
      brief({
        today: emptyToday({
          nextDeadline: {
            courseId: "c1",
            courseName: "Compilers",
            title: "Parser assignment",
            dueAt: "2026-12-09T23:59:00.000Z",
            overdue: false,
          },
        }),
      }),
    );
    expect(out).toContain("Parser assignment");
    expect(out).toContain("Compilers");
  });

  test("counts only the open board todos", () => {
    const out = formatBrief(
      brief({
        today: emptyToday({
          board: {
            whiteboardId: "wb1",
            todos: [
              {
                elementId: "e",
                itemId: "1",
                text: "Buy milk",
                completed: false,
              },
              {
                elementId: "e",
                itemId: "2",
                text: "Call bank",
                completed: false,
              },
              {
                elementId: "e",
                itemId: "3",
                text: "Fix bike",
                completed: false,
              },
              { elementId: "e", itemId: "4", text: "Old one", completed: true },
              { elementId: "e", itemId: "5", text: "Old two", completed: true },
              {
                elementId: "e",
                itemId: "6",
                text: "Old three",
                completed: true,
              },
              {
                elementId: "e",
                itemId: "7",
                text: "Old four",
                completed: true,
              },
            ],
          },
        }),
      }),
    );
    const todoLines = linesMatching(out, /to-?do/i);
    expect(todoLines.length).toBeGreaterThan(0);
    expect(todoLines.some((line) => /\b3\b/.test(line))).toBe(true);
    expect(todoLines.some((line) => /\b7\b/.test(line))).toBe(false);
  });

  test("includes the unread mail count", () => {
    const out = formatBrief(
      brief({
        today: emptyToday({
          counts: {
            triage: 0,
            actionNeeded: 11,
            unreadMail: 23,
            newContacts: 0,
            pendingComments: 0,
            budgetAlerts: 0,
          },
        }),
      }),
    );
    expect(out).toMatch(/\b23\b/);
  });

  test("includes urgent mail summaries", () => {
    const mail: BriefUrgentMail[] = [
      { summary: "Landlord needs the rent receipt today" },
      { summary: "Exam room changed", course: "Compilers" },
    ];
    const out = formatBrief(brief({ urgentMail: mail }));
    expect(out).toContain("Landlord needs the rent receipt today");
    expect(out).toContain("Exam room changed");
    expect(out).not.toMatch(NULLISH_TEXT);
  });

  test("lists at most five urgent mail summaries, the first five", () => {
    const mail: BriefUrgentMail[] = Array.from({ length: 7 }, (_, i) => ({
      summary: `Urgent summary number ${i + 1} zq`,
    }));
    const out = formatBrief(brief({ urgentMail: mail }));
    for (let i = 1; i <= 5; i++) {
      expect(out).toContain(`Urgent summary number ${i} zq`);
    }
    expect(out).not.toContain("Urgent summary number 6 zq");
    expect(out).not.toContain("Urgent summary number 7 zq");
  });

  test("lists exactly five urgent mail summaries when given exactly five", () => {
    const mail: BriefUrgentMail[] = Array.from({ length: 5 }, (_, i) => ({
      summary: `Boundary mail ${i + 1} zq`,
    }));
    const out = formatBrief(brief({ urgentMail: mail }));
    for (let i = 1; i <= 5; i++) {
      expect(out).toContain(`Boundary mail ${i} zq`);
    }
  });
});

describe("formatBrief: budget, resources, shift, memory", () => {
  test("includes the budget's available amount and its alerts", () => {
    const out = formatBrief(
      brief({
        today: emptyToday({
          budget: {
            currency: "EUR",
            plannedMinor: 150_000,
            spentMinor: 137_655,
            availableMinor: 12_345,
          },
          alerts: [
            {
              id: "al1",
              kind: "envelope_over",
              severity: "warning",
              title: "Groceries envelope over budget",
            },
          ],
        }),
      }),
    );
    expect(out).toMatch(/123[.,]45/);
    expect(out).toContain("Groceries envelope over budget");
    expect(out).not.toMatch(NULLISH_TEXT);
  });

  test("names unhealthy resources and leaves healthy ones out", () => {
    const out = formatBrief(
      brief({
        today: emptyToday({
          resources: [
            { id: "r1", name: "pi-cloud-postgres", status: "unreachable" },
            { id: "r2", name: "forge-edge-caddy", status: "degraded" },
            { id: "r3", name: "status-page-healthy", status: "healthy" },
          ],
        }),
      }),
    );
    expect(out).toContain("pi-cloud-postgres");
    expect(out).toContain("forge-edge-caddy");
    expect(out).not.toContain("status-page-healthy");
  });

  test("includes the current work shift's job", () => {
    const out = formatBrief(
      brief({
        today: emptyToday({
          shift: {
            jobName: "Alojamento Ideal",
            start: "2026-12-07T08:00:00.000Z",
            onBreak: false,
          },
        }),
      }),
    );
    expect(out).toContain("Alojamento Ideal");
  });

  test("includes the pending memory review count", () => {
    const out = formatBrief(brief({ memoryReviews: 17 }));
    const lines = linesMatching(out, /\b17\b/);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.some((line) => /memor|review/i.test(line))).toBe(true);
  });
});

describe("formatBrief: absent sources", () => {
  test("says the sources were unreachable when every source is absent", () => {
    const out = formatBrief(brief());
    expect(out.trim().length).toBeGreaterThan(0);
    expect(out).toMatch(/reach/i);
    expect(out).not.toMatch(NULLISH_TEXT);
  });

  test("omits absent sources without nullish text when only urgent mail is present", () => {
    const out = formatBrief(
      brief({ urgentMail: [{ summary: "Bank fraud alert" }] }),
    );
    expect(out).toContain("Bank fraud alert");
    expect(out).not.toMatch(NULLISH_TEXT);
    expect(out).not.toMatch(/\bmemor/i);
  });

  test("omits absent sources without nullish text when only memory reviews are present", () => {
    const out = formatBrief(brief({ memoryReviews: 4 }));
    expect(out).toMatch(/\b4\b/);
    expect(out).not.toMatch(NULLISH_TEXT);
  });

  test("renders a sparse today without nullish text for its null or missing fields", () => {
    const out = formatBrief(
      brief({
        today: emptyToday({
          agenda: [
            agendaItem({
              id: "a",
              title: "Coffee with Ana",
              start: "2026-12-07T10:00:00.000Z",
            }),
          ],
          alerts: [
            {
              id: "al1",
              kind: "envelope_over",
              severity: "info",
              title: "Dining nearly spent",
            },
          ],
        }),
      }),
    );
    expect(out).toContain("Coffee with Ana");
    expect(out).not.toMatch(NULLISH_TEXT);
  });

  test("does not mention a shift when there is none", () => {
    const withShift = formatBrief(
      brief({
        today: emptyToday({
          shift: {
            jobName: "Zyxwv Job",
            start: "2026-12-07T08:00:00.000Z",
            onBreak: false,
          },
        }),
      }),
    );
    const without = formatBrief(brief({ today: emptyToday() }));
    expect(withShift).toContain("Zyxwv Job");
    expect(without).not.toContain("Zyxwv Job");
    expect(without).not.toMatch(/\bshift\b/i);
  });
});

describe("formatBrief: composite morning", () => {
  test("a full morning carries every source at once", () => {
    const out = formatBrief(
      brief({
        today: emptyToday({
          agenda: [
            agendaItem({
              id: "a",
              title: "Thesis meeting",
              start: "2026-12-07T11:00:00.000Z",
              place: "FEUP",
            }),
          ],
          counts: {
            triage: 2,
            actionNeeded: 3,
            unreadMail: 41,
            newContacts: 1,
            pendingComments: 0,
            budgetAlerts: 1,
          },
          nextDeadline: {
            courseId: "c",
            courseName: "Machine Learning",
            title: "Final report",
            dueAt: "2026-12-08T23:59:00.000Z",
            overdue: false,
          },
          budget: {
            currency: "EUR",
            plannedMinor: 100_000,
            spentMinor: 60_000,
            availableMinor: 40_000,
          },
          alerts: [
            {
              id: "x",
              kind: "envelope_over",
              severity: "critical",
              title: "Rent envelope overspent",
            },
          ],
          resources: [{ id: "r", name: "macros-api", status: "unreachable" }],
          board: {
            whiteboardId: "wb",
            todos: [
              {
                elementId: "e",
                itemId: "1",
                text: "Renew passport",
                completed: false,
              },
            ],
          },
          shift: {
            jobName: "Cafe Majestic",
            start: "2026-12-07T07:00:00.000Z",
            onBreak: true,
          },
        }),
        urgentMail: [
          { summary: "Supervisor moved the meeting", course: "Thesis" },
        ],
        memoryReviews: 6,
      }),
    );
    for (const needle of [
      "Thesis meeting",
      "Final report",
      "Rent envelope overspent",
      "macros-api",
      "Cafe Majestic",
      "Supervisor moved the meeting",
    ]) {
      expect(out).toContain(needle);
    }
    expect(out).toMatch(/\b11:00\b/);
    expect(out).toMatch(/\b41\b/);
    expect(out).toMatch(/400[.,]00|\b400\b/);
    expect(out).toMatch(/\b6\b/);
    expect(out).not.toMatch(NULLISH_TEXT);
    expect(out).not.toContain(formatBrief(brief()).trim());
  });
});
