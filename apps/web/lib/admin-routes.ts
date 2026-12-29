import type { AdminRoutes } from "@repo/admin/routes";
import { withQuery, withSegments } from "@repo/admin/routes";

const ROOT = "/admin/dashboard";

/**
 * Where this app mounts the shared admin features.
 *
 * Web can serve dynamic segments, so a record is addressed by path. Every entry
 * here has a matching directory under `app/admin/dashboard`; adding a route
 * means adding both.
 */
export const WEB_ADMIN_ROUTES: AdminRoutes = {
  dashboardRoot: ROOT,
  settings: `${ROOT}/settings`,
  markets: `${ROOT}/markets`,
  portfolios: `${ROOT}/markets/portfolios`,
  hours: `${ROOT}/hours`,
  holdings: `${ROOT}/holdings`,

  courses: {
    root: `${ROOT}/courses`,
    new: `${ROOT}/courses/new`,
    detail: (courseId) => withSegments(`${ROOT}/courses`, courseId),
    edit: (courseId) => `${withSegments(`${ROOT}/courses`, courseId)}/edit`,
    work: (courseId, workId) =>
      withSegments(`${ROOT}/courses`, courseId, "work", workId),
    workNew: (courseId) =>
      withSegments(`${ROOT}/courses`, courseId, "work", "new"),
  },

  finance: {
    root: `${ROOT}/finance`,
    entry: (entryId) => withSegments(`${ROOT}/finance/entries`, entryId),
    entryNew: `${ROOT}/finance/entries/new`,
    rule: (ruleId) => withSegments(`${ROOT}/finance/rules`, ruleId),
    ruleNew: `${ROOT}/finance/rules/new`,
    payoutNew: `${ROOT}/finance/rules/new?kind=payout`,
    payroll: `${ROOT}/finance?tab=payroll`,
    accounts: `${ROOT}/finance/accounts`,
    account: (accountId) => withSegments(`${ROOT}/finance/accounts`, accountId),
    budget: `${ROOT}/finance?tab=budget`,
    envelope: (envelopeId) =>
      withSegments(`${ROOT}/finance/budget`, envelopeId),
    envelopeNew: `${ROOT}/finance/budget/new`,
    alerts: `${ROOT}/finance?tab=alerts`,
    reviews: `${ROOT}/finance?tab=reviews`,
  },

  blog: {
    root: `${ROOT}/blogs`,
    new: `${ROOT}/blogs/new`,
    edit: (id) => `${withSegments(`${ROOT}/blogs`, id)}/edit`,
  },

  projects: {
    root: `${ROOT}/projects`,
    new: `${ROOT}/projects/new`,
    edit: (id) => `${withSegments(`${ROOT}/projects`, id)}/edit`,
  },

  timeline: {
    root: `${ROOT}/timeline`,
    new: `${ROOT}/timeline/new`,
    edit: (id) => `${withSegments(`${ROOT}/timeline`, id)}/edit`,
  },

  contacts: {
    root: `${ROOT}/contacts`,
    detail: (ticketId) => withSegments(`${ROOT}/contacts`, ticketId),
  },

  papers: {
    root: `${ROOT}/papers`,
    read: (paperId) => `${withSegments(`${ROOT}/papers`, paperId)}/read`,
  },

  latexProject: (projectId) => withSegments(`${ROOT}/latex`, projectId),

  agentMemory: {
    root: `${ROOT}/agent-memory`,
    detail: (memoryId) => withSegments(`${ROOT}/agent-memory`, memoryId),
  },

  sprints: {
    root: `${ROOT}/sprints`,
    sprint: (sprintId) => withSegments(`${ROOT}/sprints`, sprintId),
    run: (runId) => withSegments(`${ROOT}/sprints/runs`, runId),
  },

  vivado: {
    root: `${ROOT}/vivado`,
    newProject: `${ROOT}/vivado/new`,
    project: (projectId) => withSegments(`${ROOT}/vivado/projects`, projectId),
    job: (jobId) => withSegments(`${ROOT}/vivado/jobs`, jobId),
    terminals: (terminalId) =>
      withQuery(`${ROOT}/vivado/terminals`, { terminal: terminalId }),
  },

  study: {
    index: `${ROOT}/study`,
    notebook: (notebookId) => withSegments(`${ROOT}/study`, notebookId),
    deck: (notebookId, deckId) =>
      withSegments(`${ROOT}/study`, notebookId, "decks", deckId),
    quiz: (notebookId, quizId) =>
      withSegments(`${ROOT}/study`, notebookId, "quizzes", quizId),
    review: (notebookId, deckId) =>
      withQuery(`${withSegments(`${ROOT}/study`, notebookId)}/review`, {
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

  surface: (surfaceId) => withSegments(`${ROOT}/surface`, surfaceId),
  surfaceAt: (pathname) => {
    const prefix = `${ROOT}/surface/`;
    if (!pathname.startsWith(prefix)) return null;
    return decodeURIComponent(pathname.slice(prefix.length)) || null;
  },

  workspace: {
    page: (pageId) => withSegments(`${ROOT}/page`, pageId),
    pageAt: (pathname) => {
      const prefix = `${ROOT}/page/`;
      if (!pathname.startsWith(prefix)) return null;
      return decodeURIComponent(pathname.slice(prefix.length)) || null;
    },
    // Only the modules this app has a surface for; the rest stay desktop-only.
    modules: {
      inbox: `${ROOT}/inbox`,
      contacts: `${ROOT}/contacts`,
      calendar: `${ROOT}/calendar`,
      timetable: `${ROOT}/timetable`,
      courses: `${ROOT}/courses`,
      hours: `${ROOT}/hours`,
      notes: `${ROOT}/notes`,
      papers: `${ROOT}/papers`,
      study: `${ROOT}/study`,
      latex: `${ROOT}/latex`,
      explored: `${ROOT}/explored`,
      finance: `${ROOT}/finance`,
      budget: `${ROOT}/finance?tab=budget`,
      markets: `${ROOT}/markets`,
      portfolios: `${ROOT}/markets/portfolios`,
      holdings: `${ROOT}/holdings`,
      blog: `${ROOT}/blogs`,
      "blog-new": `${ROOT}/blogs/new`,
      comments: `${ROOT}/blogs/comments`,
      projects: `${ROOT}/projects`,
      "projects-new": `${ROOT}/projects/new`,
      timeline: `${ROOT}/timeline`,
      now: `${ROOT}/now-page`,
      cv: `${ROOT}/cv`,
      resources: `${ROOT}/resources`,
      authenticator: `${ROOT}/authenticator`,
      "agent-memory": `${ROOT}/agent-memory`,
      "agent-tasks": `${ROOT}/agent-tasks`,
      sprints: `${ROOT}/sprints`,
      vivado: `${ROOT}/vivado`,
      "llm-usage": `${ROOT}/llm-usage`,
      settings: `${ROOT}/settings`,
    },
  },
};
