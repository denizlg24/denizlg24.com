import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  jest,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  type QuotesResponse,
  quotesResponseSchema,
} from "@repo/markets/schemas";
import {
  type BrokerageOverview,
  brokerageOverviewSchema,
  type ComponentBinding,
  type ComponentProp,
  type ComponentPropValues,
} from "@repo/schemas";
import type { AdminClient, AdminRequestOptions } from "../../client";
import type { AdminRoutes } from "../../routes";
import type { ComponentData } from "./use-component-data";

/*
 * useComponentData mounted under a real AdminProvider in happy-dom. The
 * client is the real transport over a fake fetch, wrapped so every endpoint
 * the hook asks for is recorded. Only fetch (the network boundary) is faked.
 */

beforeAll(() => {
  GlobalRegistrator.register();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const OVERVIEW: BrokerageOverview = {
  account: { accountId: "U1234567", baseCurrency: "EUR" },
  sync: { lastSyncedAt: "2026-12-08T06:00:00.000Z" },
  asOf: "2026-12-05",
  pricedAt: null,
  totals: {
    nav: 12_500,
    cash: 500,
    netDeposits: 11_000,
    pnl: 1_500,
    cumulativeReturn: 0.12,
    dayPnl: 25,
    dayReturn: 0.002,
    income: 40,
    commissions: 6,
  },
  holdings: [
    {
      conid: "756733",
      symbol: "SPY",
      description: "SPDR S&P 500 ETF TRUST",
      listingExchange: "ARCA",
      assetCategory: "STK",
      currency: "USD",
      fxRateToBase: 0.95,
      quantity: 20,
      markPrice: 600,
      value: 12_000,
      valueBase: 11_400,
      costBasis: 10_000,
      costBasisPrice: 500,
      unrealizedPnl: 2_000,
      unrealizedPnlBase: 1_900,
      percentOfNav: 91.2,
      dayChange: 0.002,
      pricing: "statement",
      quotedAt: null,
    },
  ],
  cash: [{ currency: "EUR", amount: 500, settled: 500 }],
  series: [
    {
      date: "2026-12-05",
      nav: 12_500,
      netDeposits: 11_000,
      cumulativeReturn: 0.12,
    },
  ],
  activity: [],
};

const QUOTES: QuotesResponse = {
  quotes: [
    {
      ticker: "SPY",
      last: 600.5,
      prevClose: 598,
      open: 599,
      high: 601,
      low: 597.5,
      volume: 1_000_000,
      bid: null,
      ask: null,
      ts: "2026-12-08T15:00:00.000Z",
      source: "yahoo",
      provider: "yahoo",
      currency: "USD",
    },
    {
      ticker: "QQQ",
      last: 520,
      prevClose: 515,
      open: 516,
      high: 521,
      low: 514,
      volume: 500_000,
      bid: 519.9,
      ask: 520.1,
      ts: "2026-12-08T15:00:00.000Z",
      source: "cache",
      currency: "USD",
    },
  ],
  stale: true,
};

const COLLECTION_ROWS = { rows: [], total: 0 };

const QUOTES_PATH = "markets/quotes?tickers=SPY%2CQQQ";

const ROUTES: AdminRoutes = {
  dashboardRoot: "/d",
  settings: "/d/settings",
  markets: "/d/markets",
  portfolios: "/d/portfolios",
  hours: "/d/hours",
  holdings: "/d/holdings",
  courses: {
    root: "/d/courses",
    new: "/d/courses/new",
    edit: (id) => `/d/courses/${id}/edit`,
    detail: (id) => `/d/courses/${id}`,
    work: (id, workId) => `/d/courses/${id}/${workId}`,
    workNew: (id) => `/d/courses/${id}/new`,
  },
  finance: {
    root: "/d/finance",
    entry: (id) => `/d/finance/entry/${id}`,
    entryNew: "/d/finance/entry/new",
    rule: (id) => `/d/finance/rule/${id}`,
    ruleNew: "/d/finance/rule/new",
    payoutNew: "/d/finance/payout/new",
    payroll: "/d/finance/payroll",
    accounts: "/d/finance/accounts",
    account: (id) => `/d/finance/accounts/${id}`,
    budget: "/d/finance/budget",
    envelope: (id) => `/d/finance/envelope/${id}`,
    envelopeNew: "/d/finance/envelope/new",
    alerts: "/d/finance/alerts",
    reviews: "/d/finance/reviews",
  },
  blog: { root: "/d/blog", new: "/d/blog/new", edit: (id) => `/d/blog/${id}` },
  projects: {
    root: "/d/projects",
    new: "/d/projects/new",
    edit: (id) => `/d/projects/${id}`,
  },
  timeline: {
    root: "/d/timeline",
    new: "/d/timeline/new",
    edit: (id) => `/d/timeline/${id}`,
  },
  contacts: { root: "/d/contacts", detail: (id) => `/d/contacts/${id}` },
  papers: { root: "/d/papers", read: (id) => `/d/papers/${id}` },
  latexProject: (id) => `/d/latex/${id}`,
  agentMemory: { root: "/d/memory", detail: (id) => `/d/memory/${id}` },
  sprints: {
    root: "/d/sprints",
    sprint: (id) => `/d/sprints/${id}`,
    run: (id) => `/d/sprints/runs/${id}`,
  },
  vivado: {
    root: "/d/vivado",
    newProject: "/d/vivado/new",
    project: (id) => `/d/vivado/projects/${id}`,
    job: (id) => `/d/vivado/jobs/${id}`,
    terminals: (id) =>
      id ? `/d/vivado/terminals?terminal=${id}` : "/d/vivado/terminals",
  },
  study: {
    index: "/d/study",
    notebook: (id) => `/d/study/${id}`,
    deck: (id, deckId) => `/d/study/${id}/decks/${deckId}`,
    quiz: (id, quizId) => `/d/study/${id}/quizzes/${quizId}`,
    review: (id) => `/d/study/${id}/review`,
  },
  market: {
    root: "/d/markets",
    portfolios: "/d/portfolios",
    portfolio: (id) => `/d/portfolios/${id}`,
    ticker: (symbol) => `/d/markets/${symbol}`,
  },
  workspace: {
    page: (id) => `/d/w/${id}`,
    pageAt: () => null,
    modules: {},
  },
  surface: (id) => `/d/s/${id}`,
  surfaceAt: () => null,
};

type Answer = "ok" | "fail" | "malformed";

interface FakeApi {
  client: AdminClient;
  /** Every endpoint passed to client.get, in order. */
  gets: string[];
  /** Every endpoint passed to client.get or client.post, in order. */
  requests: string[];
  /** Every URL that reached fetch, whichever client method sent it. */
  urls: string[];
}

function json(status: number, body: object): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function fakeApi(answers: {
  brokerage?: Answer;
  quotes?: Answer;
  overview?: BrokerageOverview;
}): Promise<FakeApi> {
  const { createAdminClient } = await import("../../client");
  const urls: string[] = [];
  const fetchImpl = async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    urls.push(url);
    if (url.includes("/brokerage")) {
      const answer = answers.brokerage ?? "ok";
      if (answer === "fail") return json(500, { error: "brokerage down" });
      if (answer === "malformed") return json(200, { holdings: "nope" });
      return json(200, answers.overview ?? OVERVIEW);
    }
    if (url.includes("/markets/realtime/token")) {
      return json(503, { error: "relay unavailable" });
    }
    if (url.includes("/markets/quotes")) {
      const answer = answers.quotes ?? "ok";
      if (answer === "fail") return json(502, { error: "quotes down" });
      if (answer === "malformed") return json(200, { quotes: 3 });
      return json(200, QUOTES);
    }
    return json(200, COLLECTION_ROWS);
  };
  const inner = createAdminClient({
    baseUrl: "http://admin.test/api/admin",
    fetchImpl,
  });
  const gets: string[] = [];
  const requests: string[] = [];
  const client: AdminClient = {
    ...inner,
    get<T>(endpoint: string, options?: AdminRequestOptions): Promise<T> {
      gets.push(endpoint);
      requests.push(endpoint);
      return inner.get<T>(endpoint, options);
    },
    post<T>(
      endpoint: string,
      body?: unknown,
      options?: AdminRequestOptions,
    ): Promise<T> {
      requests.push(endpoint);
      return inner.post<T>(endpoint, body, options);
    },
  };
  return { client, gets, requests, urls };
}

const NO_PROPS: ComponentProp[] = [];
const NO_VALUES: ComponentPropValues = {};

const BROKERAGE: ComponentBinding = { name: "account", kind: "brokerage" };
const QUOTES_BINDING: ComponentBinding = {
  name: "watch",
  kind: "quotes",
  tickers: ["SPY", "QQQ"],
};
const COLLECTION: ComponentBinding = {
  name: "people",
  kind: "collection",
  query: { collection: "contacts", filter: [], limit: 50 },
};

interface Mounted {
  current: () => ComponentData;
  unmount: () => Promise<void>;
}

let mounted: Mounted | null = null;

/** Lets pending fetches resolve and React commit, without touching timers. */
async function flush() {
  const { act } = await import("react");
  await act(async () => {
    for (let i = 0; i < 50; i++) await Promise.resolve();
  });
}

async function mount(
  bindings: ComponentBinding[],
  client: AdminClient,
): Promise<Mounted> {
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { AdminProvider } = await import("../../provider");
  const { useComponentData } = await import("./use-component-data");

  let latest: ComponentData | null = null;
  function Probe() {
    latest = useComponentData(bindings, NO_PROPS, NO_VALUES);
    return null;
  }
  const value = {
    client,
    routes: ROUTES,
    platform: {
      openExternal: () => {},
      navigate: () => {},
      copyText: async () => {},
      notify: () => {},
      downloadFile: async () => {},
    },
  };
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      createElement(AdminProvider, { value, children: createElement(Probe) }),
    );
  });
  await flush();
  await flush();
  const handle: Mounted = {
    current: () => {
      if (!latest) throw new Error("hook never rendered");
      return latest;
    },
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    },
  };
  mounted = handle;
  return handle;
}

afterEach(async () => {
  if (mounted) await mounted.unmount();
  mounted = null;
  jest.useRealTimers();
});

describe("fixtures", () => {
  test("the fixtures satisfy the wire schemas", () => {
    expect(brokerageOverviewSchema.safeParse(OVERVIEW).success).toBe(true);
    expect(quotesResponseSchema.safeParse(QUOTES).success).toBe(true);
  });
});

describe("brokerage binding", () => {
  test("reads the brokerage endpoint", async () => {
    const api = await fakeApi({});
    await mount([BROKERAGE], api.client);
    expect(api.gets).toContain("brokerage");
  });

  test("puts the brokerage overview under the binding's name", async () => {
    const api = await fakeApi({});
    const view = await mount([BROKERAGE], api.client);
    const data = view.current();
    expect(data.loading).toBe(false);
    expect(data.scope.account).toEqual(OVERVIEW);
    expect(Object.keys(data.errors)).not.toContain("account");
  });

  test("a response that is not an overview is an error, not data", async () => {
    const api = await fakeApi({ brokerage: "malformed" });
    const view = await mount([BROKERAGE], api.client);
    const data = view.current();
    expect(Object.keys(data.errors)).toContain("account");
    expect(Object.keys(data.scope)).not.toContain("account");
  });

  test("a failing request records an error under the binding's name", async () => {
    const api = await fakeApi({ brokerage: "fail" });
    const view = await mount([BROKERAGE], api.client);
    const data = view.current();
    expect(typeof data.errors.account).toBe("string");
    expect(data.errors.account?.length ?? 0).toBeGreaterThan(0);
    expect(Object.keys(data.scope)).not.toContain("account");
  });
});

describe("quotes binding", () => {
  test("asks for the tickers comma-joined and URL-encoded", async () => {
    const api = await fakeApi({});
    await mount([QUOTES_BINDING], api.client);
    expect(api.gets).toContain(QUOTES_PATH);
  });

  test("encodes characters that are special in a query string", async () => {
    const api = await fakeApi({});
    await mount(
      [{ name: "fx", kind: "quotes", tickers: ["EURUSD=X", "^GSPC"] }],
      api.client,
    );
    const expected = `markets/quotes?tickers=${encodeURIComponent("EURUSD=X,^GSPC")}`;
    expect(expected).toBe("markets/quotes?tickers=EURUSD%3DX%2C%5EGSPC");
    expect(api.gets).toContain(expected);
  });

  test("puts quotes and staleness under the binding's name", async () => {
    const api = await fakeApi({});
    const view = await mount([QUOTES_BINDING], api.client);
    const data = view.current();
    expect(data.loading).toBe(false);
    expect(data.scope.watch).toEqual({ quotes: QUOTES.quotes, stale: true });
    expect(Object.keys(data.errors)).not.toContain("watch");
  });

  test("a failing request records an error message under the binding's name", async () => {
    const api = await fakeApi({ quotes: "fail" });
    const view = await mount([QUOTES_BINDING], api.client);
    const data = view.current();
    expect(typeof data.errors.watch).toBe("string");
    expect(data.errors.watch?.length ?? 0).toBeGreaterThan(0);
    expect(Object.keys(data.scope)).not.toContain("watch");
  });

  test("a response that is not a quotes response is an error, not data", async () => {
    const api = await fakeApi({ quotes: "malformed" });
    const view = await mount([QUOTES_BINDING], api.client);
    const data = view.current();
    expect(Object.keys(data.errors)).toContain("watch");
    expect(Object.keys(data.scope)).not.toContain("watch");
  });
});

describe("independent bindings", () => {
  test("a failing brokerage binding does not stop quotes loading", async () => {
    const api = await fakeApi({ brokerage: "fail" });
    const view = await mount([BROKERAGE, QUOTES_BINDING], api.client);
    const data = view.current();
    expect(data.scope.watch).toEqual({ quotes: QUOTES.quotes, stale: true });
    expect(Object.keys(data.errors)).toEqual(["account"]);
  });

  test("a failing quotes binding does not stop the brokerage loading", async () => {
    const api = await fakeApi({ quotes: "fail" });
    const view = await mount([QUOTES_BINDING, BROKERAGE], api.client);
    const data = view.current();
    expect(data.scope.account).toEqual(OVERVIEW);
    expect(Object.keys(data.errors)).toEqual(["watch"]);
  });
});

/** A request any live-quote subscription would make: a relay token or a quotes poll. */
function relayTraffic(api: FakeApi): string[] {
  return api.urls.filter(
    (url) =>
      url.includes("/markets/realtime/token") ||
      url.includes("/markets/quotes"),
  );
}

async function advance(ms: number) {
  jest.advanceTimersByTime(ms);
  await flush();
  await flush();
}

describe("refresh cadence", () => {
  test("bindings reload after 5 minutes, not before", async () => {
    jest.useFakeTimers();
    const api = await fakeApi({});
    await mount([COLLECTION], api.client);
    const initial = api.requests.length;
    expect(initial).toBeGreaterThan(0);

    await advance(60_000);
    expect(api.requests.length).toBe(initial);

    await advance(239_000);
    expect(api.requests.length).toBe(initial);

    await advance(1_000);
    expect(api.requests.length).toBeGreaterThan(initial);
    const afterFirst = api.requests.length;

    await advance(300_000);
    expect(api.requests.length).toBeGreaterThan(afterFirst);
  });

  test("a brokerage binding also reloads on the 5-minute cadence, not every minute", async () => {
    jest.useFakeTimers();
    const api = await fakeApi({});
    await mount([BROKERAGE], api.client);
    const count = () => api.gets.filter((e) => e === "brokerage").length;
    const initial = count();
    expect(initial).toBeGreaterThan(0);

    await advance(60_000);
    expect(count()).toBe(initial);

    await advance(239_000);
    expect(count()).toBe(initial);

    await advance(1_000);
    expect(count()).toBe(initial + 1);
  });
});

describe("live quote streaming", () => {
  const WITH_QUOTE_TICKER: BrokerageOverview = {
    ...OVERVIEW,
    holdings: OVERVIEW.holdings.map((h) => ({
      ...h,
      quoteTicker: "SPY",
      quoteCurrency: "USD",
    })),
  };

  test("a component without market bindings opens no relay connection", async () => {
    jest.useFakeTimers();
    const api = await fakeApi({});
    await mount([COLLECTION], api.client);
    await advance(299_000);
    expect(relayTraffic(api)).toEqual([]);
  });

  test("a brokerage overview whose holdings have no quote ticker opens no relay connection", async () => {
    jest.useFakeTimers();
    const api = await fakeApi({});
    expect(OVERVIEW.holdings.every((h) => h.quoteTicker === undefined)).toBe(
      true,
    );
    await mount([BROKERAGE], api.client);
    await advance(299_000);
    expect(relayTraffic(api)).toEqual([]);
  });

  test("a brokerage overview with quote tickers subscribes to live quotes", async () => {
    jest.useFakeTimers();
    const api = await fakeApi({ overview: WITH_QUOTE_TICKER });
    expect(brokerageOverviewSchema.safeParse(WITH_QUOTE_TICKER).success).toBe(
      true,
    );
    await mount([BROKERAGE], api.client);
    await advance(60_000);
    expect(relayTraffic(api).length).toBeGreaterThan(0);
  });
});

describe("useQuotes enabled flag", () => {
  async function mountQuotes(
    client: AdminClient,
    options: { enabled?: boolean } | undefined,
  ): Promise<void> {
    const { act, createElement } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { AdminProvider } = await import("../../provider");
    const { useQuotes } = await import("../../markets/use-quotes");
    const tickers = ["SPY"];
    function WithoutOptions() {
      useQuotes(tickers);
      return null;
    }
    function WithOptions({ enabled }: { enabled?: boolean }) {
      useQuotes(tickers, { enabled });
      return null;
    }
    const probe =
      options === undefined
        ? createElement(WithoutOptions)
        : createElement(WithOptions, options);
    const value = {
      client,
      routes: ROUTES,
      platform: {
        openExternal: () => {},
        navigate: () => {},
        copyText: async () => {},
        notify: () => {},
        downloadFile: async () => {},
      },
    };
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(createElement(AdminProvider, { value, children: probe }));
    });
    await flush();
    mounted = {
      current: () => {
        throw new Error("no component data here");
      },
      unmount: async () => {
        await act(async () => {
          root.unmount();
        });
        host.remove();
      },
    };
  }

  test("enabled: false opens no socket and does no polling", async () => {
    jest.useFakeTimers();
    const api = await fakeApi({});
    await mountQuotes(api.client, { enabled: false });
    await advance(120_000);
    expect(relayTraffic(api)).toEqual([]);
  });

  test("without options it still subscribes", async () => {
    jest.useFakeTimers();
    const api = await fakeApi({});
    await mountQuotes(api.client, undefined);
    await advance(60_000);
    expect(relayTraffic(api).length).toBeGreaterThan(0);
  });
});
