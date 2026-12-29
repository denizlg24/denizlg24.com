import type { AdminRoutes } from "@repo/admin/routes";
import { withQuery } from "@repo/admin/routes";
import type { ModuleId } from "@repo/admin/workspace/modules";

const ROOT = "/dashboard";

/**
 * Where this app mounts the shared admin features.
 *
 * This app is a static export, so a dynamic segment has no page to serve: every
 * record is addressed by query parameter against a real exported route. Each
 * base path here needs a matching directory under `app/dashboard` *and* an
 * entry in `KNOWN_ROUTES` (`context/user-context.tsx`) — an unregistered path
 * renders the not-found screen rather than the page. Every workspace module
 * has a surface here, so the map is complete.
 */
export const DESKTOP_ADMIN_ROUTES: AdminRoutes = {
  dashboardRoot: ROOT,
  settings: `${ROOT}/settings`,
  markets: `${ROOT}/markets`,
  portfolios: `${ROOT}/markets/portfolios`,
  hours: `${ROOT}/hours`,
  holdings: `${ROOT}/holdings`,

  courses: {
    root: `${ROOT}/courses`,
    new: `${ROOT}/courses/new`,
    detail: (courseId) => withQuery(`${ROOT}/courses`, { id: courseId }),
    edit: (courseId) => withQuery(`${ROOT}/courses/edit`, { id: courseId }),
    work: (courseId, workId) =>
      withQuery(`${ROOT}/courses/work`, { id: courseId, workId }),
    workNew: (courseId) => withQuery(`${ROOT}/courses/work`, { id: courseId }),
  },

  finance: {
    root: `${ROOT}/finance`,
    entry: (entryId) => withQuery(`${ROOT}/finance/entry`, { id: entryId }),
    entryNew: `${ROOT}/finance/entry`,
    rule: (ruleId) => withQuery(`${ROOT}/finance/rule`, { id: ruleId }),
    ruleNew: `${ROOT}/finance/rule`,
    payoutNew: withQuery(`${ROOT}/finance/rule`, { kind: "payout" }),
    payroll: `${ROOT}/finance?tab=payroll`,
    accounts: `${ROOT}/finance/accounts`,
    account: (accountId) =>
      withQuery(`${ROOT}/finance/accounts`, { id: accountId }),
    budget: `${ROOT}/finance?tab=budget`,
    envelope: (envelopeId) =>
      withQuery(`${ROOT}/finance/envelope`, { id: envelopeId }),
    envelopeNew: `${ROOT}/finance/envelope`,
    alerts: `${ROOT}/finance?tab=alerts`,
    reviews: `${ROOT}/finance?tab=reviews`,
  },

  blog: {
    root: `${ROOT}/blog`,
    new: `${ROOT}/blog/new`,
    edit: (id) => withQuery(`${ROOT}/blog/edit`, { id }),
  },

  projects: {
    root: `${ROOT}/projects`,
    new: `${ROOT}/projects/new`,
    edit: (id) => withQuery(`${ROOT}/projects/edit`, { id }),
  },

  timeline: {
    root: `${ROOT}/timeline`,
    new: `${ROOT}/timeline/new`,
    edit: (id) => withQuery(`${ROOT}/timeline/edit`, { id }),
  },

  contacts: {
    root: `${ROOT}/contacts`,
    detail: (ticketId) =>
      withQuery(`${ROOT}/contacts/detail`, { id: ticketId }),
  },

  papers: {
    root: `${ROOT}/papers`,
    read: (paperId) => withQuery(`${ROOT}/papers/read`, { id: paperId }),
  },

  latexProject: (projectId) =>
    withQuery(`${ROOT}/latex/project`, { id: projectId }),

  agentMemory: {
    root: `${ROOT}/agent-memory`,
    detail: (memoryId) =>
      withQuery(`${ROOT}/agent-memory/detail`, { id: memoryId }),
  },

  sprints: {
    root: `${ROOT}/sprints`,
    sprint: (sprintId) => withQuery(`${ROOT}/sprints`, { id: sprintId }),
    run: (runId) => withQuery(`${ROOT}/sprints`, { run: runId }),
  },

  vivado: {
    root: `${ROOT}/vivado`,
    newProject: `${ROOT}/vivado/new`,
    project: (projectId) =>
      withQuery(`${ROOT}/vivado/project`, { id: projectId }),
    job: (jobId) => withQuery(`${ROOT}/vivado/job`, { id: jobId }),
    terminals: (terminalId) =>
      withQuery(`${ROOT}/vivado/terminals`, { terminal: terminalId }),
  },

  study: {
    index: `${ROOT}/study`,
    notebook: (notebookId) => withQuery(`${ROOT}/study`, { id: notebookId }),
    deck: (notebookId, deckId) =>
      withQuery(`${ROOT}/study`, { id: notebookId, deck: deckId }),
    quiz: (notebookId, quizId) =>
      withQuery(`${ROOT}/study`, { id: notebookId, quiz: quizId }),
    review: (notebookId, deckId) =>
      withQuery(`${ROOT}/study`, {
        id: notebookId,
        review: "1",
        deck: deckId,
      }),
  },

  market: {
    root: `${ROOT}/markets`,
    portfolios: `${ROOT}/markets/portfolios`,
    portfolio: (portfolioId) =>
      withQuery(`${ROOT}/markets/portfolios`, { portfolio: portfolioId }),
    ticker: (symbol) => withQuery(`${ROOT}/markets`, { ticker: symbol }),
  },

  surface: (surfaceId) => withQuery(`${ROOT}/surface`, { id: surfaceId }),
  surfaceAt: (pathname, search) =>
    pathname === `${ROOT}/surface` ? search.get("id") : null,

  workspace: {
    page: (pageId) => withQuery(`${ROOT}/page`, { id: pageId }),
    pageAt: (pathname, search) =>
      pathname === `${ROOT}/page` ? search.get("id") : null,
    modules: {
      inbox: `${ROOT}/inbox`,
      triage: `${ROOT}/triage`,
      contacts: `${ROOT}/contacts`,
      people: `${ROOT}/people`,
      calendar: `${ROOT}/calendar`,
      timetable: `${ROOT}/timetable`,
      courses: `${ROOT}/courses`,
      kanban: `${ROOT}/kanban`,
      hours: `${ROOT}/hours`,
      pomodoro: `${ROOT}/pomodoro`,
      notes: `${ROOT}/notes`,
      journal: `${ROOT}/journal`,
      "voice-notes": `${ROOT}/voice-notes`,
      papers: `${ROOT}/papers`,
      study: `${ROOT}/study`,
      whiteboard: `${ROOT}/whiteboard`,
      "whiteboard-today": `${ROOT}/whiteboard/today`,
      spreadsheets: `${ROOT}/spreadsheets`,
      latex: `${ROOT}/latex`,
      explored: `${ROOT}/explored`,
      finance: `${ROOT}/finance`,
      budget: `${ROOT}/finance/budget`,
      markets: `${ROOT}/markets`,
      portfolios: `${ROOT}/markets/portfolios`,
      holdings: `${ROOT}/holdings`,
      blog: `${ROOT}/blog`,
      "blog-new": `${ROOT}/blog/new`,
      comments: `${ROOT}/blog/comments`,
      projects: `${ROOT}/projects`,
      "projects-new": `${ROOT}/projects/new`,
      timeline: `${ROOT}/timeline`,
      now: `${ROOT}/now`,
      cv: `${ROOT}/cv`,
      resources: `${ROOT}/resources`,
      authenticator: `${ROOT}/authenticator`,
      "agent-memory": `${ROOT}/agent-memory`,
      "agent-tasks": `${ROOT}/agent-tasks`,
      sprints: `${ROOT}/sprints`,
      vivado: `${ROOT}/vivado`,
      "llm-usage": `${ROOT}/llm-usage`,
      settings: `${ROOT}/settings`,
    } satisfies Record<ModuleId, string>,
  },
};
