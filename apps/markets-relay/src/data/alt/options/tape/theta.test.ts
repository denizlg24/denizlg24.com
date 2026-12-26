import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { AltUnavailable } from "../../types";
import {
  clock,
  fetchFills,
  parseFills,
  parseOcc,
  rootsOf,
  tapeConfigured,
} from "./theta";
import type { Fill } from "./types";

const HEADER =
  "symbol,expiration,strike,right,trade_timestamp,quote_timestamp,sequence,ext_condition1,ext_condition2,ext_condition3,ext_condition4,condition,size,exchange,price,bid_size,bid_exchange,bid,bid_condition,ask_size,ask_exchange,ask,ask_condition";
const ROW =
  "AAPL,2024-11-08,220.000,CALL,2024-11-04T09:30:00.471,2024-11-04T09:30:00.396,18902138,255,255,255,255,130,2,22,3.90,14,47,3.90,50,14,47,4.05,50";

const DOCUMENTED: Fill = {
  contract: "AAPL241108C00220000",
  side: "call",
  strike: 220,
  expiry: "2024-11-08",
  ms: 9.5 * 3_600_000 + 471,
  sequence: 18902138,
  condition: 130,
  size: 2,
  exchange: 22,
  price: 3.9,
  bid: 3.9,
  ask: 4.05,
};

const columns = HEADER.split(",");
const cells = ROW.split(",");
const documentedCell = (column: string) => {
  const cell = cells[columns.indexOf(column)];
  if (cell === undefined) throw new Error(`no documented ${column}`);
  return cell;
};
const row = (changes: Record<string, string> = {}, from = columns) =>
  from.map((column) => changes[column] ?? documentedCell(column)).join(",");

const NEEDED = [
  "symbol",
  "expiration",
  "strike",
  "right",
  "trade_timestamp",
  "sequence",
  "condition",
  "size",
  "exchange",
  "price",
  "bid",
  "ask",
];

describe("parseFills", () => {
  test("reads the documented row", () => {
    expect(parseFills(`${HEADER}\n${ROW}\n`)).toEqual([DOCUMENTED]);
  });

  test("finds columns by name in any order", () => {
    const reversed = [...columns].reverse();
    expect(parseFills(`${reversed.join(",")}\n${row({}, reversed)}`)).toEqual([
      DOCUMENTED,
    ]);
  });

  test("ignores columns it does not know", () => {
    expect(parseFills(`venue,${HEADER},note\nX,${ROW},Y`)).toEqual([
      DOCUMENTED,
    ]);
  });

  test("needs only the columns a fill is made of", () => {
    expect(parseFills(`${NEEDED.join(",")}\n${row({}, NEEDED)}`)).toEqual([
      DOCUMENTED,
    ]);
  });

  test("accepts CRLF line endings and blank lines", () => {
    expect(parseFills(`${HEADER}\r\n\r\n${ROW}\r\n\r\n${ROW}\r\n\r\n`)).toEqual(
      [DOCUMENTED, DOCUMENTED],
    );
  });

  test("accepts CRLF when the last column is one it needs", () => {
    const askLast = [...columns.filter((name) => name !== "ask"), "ask"];
    expect(
      parseFills(`${askLast.join(",")}\r\n${row({}, askLast)}\r\n`),
    ).toEqual([DOCUMENTED]);
  });

  const quote = (line: string) =>
    line
      .split(",")
      .map((cell) => `"${cell}"`)
      .join(",");

  test("accepts quoted cells in a row", () => {
    expect(parseFills(`${HEADER}\n${quote(ROW)}`)).toEqual([DOCUMENTED]);
  });

  test("accepts quoted cells in the header", () => {
    expect(parseFills(`${quote(HEADER)}\n${ROW}`)).toEqual([DOCUMENTED]);
  });

  test("keeps a comma inside a quoted cell in that cell", () => {
    expect(parseFills(`note,${HEADER}\n"late, resent",${ROW}`)).toEqual([
      DOCUMENTED,
    ]);
  });

  test.each([
    ["CALL", "call", "AAPL241108C00220000"],
    ["C", "call", "AAPL241108C00220000"],
    ["PUT", "put", "AAPL241108P00220000"],
    ["P", "put", "AAPL241108P00220000"],
  ] as const)("right %s is a %s", (right, side, contract) => {
    expect(parseFills(`${HEADER}\n${row({ right })}`)).toEqual([
      { ...DOCUMENTED, side, contract },
    ]);
  });

  test("keeps negative sequence numbers", () => {
    expect(
      parseFills(`${HEADER}\n${row({ sequence: "-1348712035" })}`),
    ).toEqual([{ ...DOCUMENTED, sequence: -1348712035 }]);
  });

  test("keeps a zero bid", () => {
    expect(parseFills(`${HEADER}\n${row({ bid: "0.00" })}`)).toEqual([
      { ...DOCUMENTED, bid: 0 },
    ]);
  });

  test("writes every cent strike exactly into the OCC symbol", () => {
    const cents = Array.from({ length: 5_000 }, (_, index) => index + 1);
    const lines = cents.map((value) =>
      row({ strike: `${(value / 100).toFixed(2)}0` }),
    );
    expect(
      parseFills([HEADER, ...lines].join("\n")).map((fill) => fill.contract),
    ).toEqual(
      cents.map((value) => `AAPL241108C${String(value).padStart(7, "0")}0`),
    );
  });

  test.each([
    ["2024-11-04T00:00:00.000", 0],
    ["2024-11-04T16:14:59.999", 58_499_999],
    ["2024-07-05T09:30:00.000", 34_200_000],
  ])("%s is %d ms into the New York day", (stamp, ms) => {
    expect(parseFills(`${HEADER}\n${row({ trade_timestamp: stamp })}`)).toEqual(
      [{ ...DOCUMENTED, ms }],
    );
  });

  test.each([
    ["trade_timestamp", "yesterday"],
    ["trade_timestamp", ""],
    ["right", "X"],
    ["right", ""],
    ["size", "many"],
    ["size", ""],
    ["price", "n/a"],
    ["price", ""],
    ["strike", "atm"],
    ["strike", ""],
  ])("drops only the row whose %s is %p", (column, value) => {
    expect(
      parseFills(`${HEADER}\n${ROW}\n${row({ [column]: value })}\n${ROW}`),
    ).toEqual([DOCUMENTED, DOCUMENTED]);
  });

  test.each(NEEDED)("refuses a header without %s", (missing) => {
    const kept = columns.filter((name) => name !== missing);
    expect(() => parseFills(`${kept.join(",")}\n${row({}, kept)}`)).toThrow(
      AltUnavailable,
    );
  });

  test("reads a header alone as no fills", () => {
    expect(parseFills(HEADER)).toEqual([]);
    expect(parseFills(`${HEADER}\r\n`)).toEqual([]);
  });
});

describe("contracts and roots", () => {
  test.each([
    ["AAPL241108C00220000", "AAPL", "2024-11-08", "call", 220],
    ["SPXW260116P05812500", "SPXW", "2026-01-16", "put", 5812.5],
    ["F260116C00012350", "F", "2026-01-16", "call", 12.35],
    ["SIRI260116P00000500", "SIRI", "2026-01-16", "put", 0.5],
  ] as const)("parses %s", (contract, root, expiry, side, strike) => {
    expect(parseOcc(contract)).toEqual({ root, expiry, side, strike });
  });

  test.each([
    "",
    "AAPL",
    "241108C00220000",
    "AAPL241108X00220000",
    "AAPL241108C0022000",
    "AAPL241108C002200000",
    "AAPL241108C00220000 extra",
  ])("%p is not a contract", (text) => {
    expect(parseOcc(text)).toBeNull();
  });

  test("reads back the contract parseFills wrote", () => {
    for (const { contract, expiry, side, strike } of parseFills(
      `${HEADER}\n${ROW}\n${row({ symbol: "BRKB", strike: "462.500", right: "PUT" })}`,
    ))
      expect(parseOcc(contract)).toMatchObject({ expiry, side, strike });
  });

  test("a stock has its own root", () => {
    expect(rootsOf("AAPL")).toEqual(["AAPL"]);
  });

  test("a share class loses its dash", () => {
    expect(rootsOf("BRK-B")).toEqual(["BRKB"]);
  });

  test.each([
    ["^SPX", ["SPX", "SPXW"]],
    ["^NDX", ["NDX", "NDXP"]],
    ["^RUT", ["RUT", "RUTW"]],
    ["^VIX", ["VIX", "VIXW"]],
  ])("index %s trades under %p", (symbol, roots) => {
    expect([...rootsOf(symbol)].sort()).toEqual(roots);
  });

  test.each([
    [0, "00:00:00.000"],
    [7, "00:00:00.007"],
    [34_200_471, "09:30:00.471"],
    [57_600_000, "16:00:00.000"],
    [86_399_999, "23:59:59.999"],
  ])("clock(%d) is %s", (ms, expected) => {
    expect(clock(ms)).toBe(expected);
  });
});

describe("fetchFills", () => {
  const saved = {
    url: process.env.THETADATA_URL,
    concurrency: process.env.THETADATA_CONCURRENCY,
  };
  const restore = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };

  let respond: (url: URL) => Response | Promise<Response>;
  let requests: URL[] = [];
  let terminal: ReturnType<typeof Bun.serve>;

  const csv = () => new Response(`${HEADER}\n${ROW}\n`);
  const query = {
    root: "AAPL",
    date: "2024-11-04",
    fromMs: 34_200_000,
    toMs: 36_000_000,
  };

  const refusal = async (request: Promise<Fill[]>) => {
    try {
      await request;
    } catch (error) {
      if (error instanceof AltUnavailable) return error;
      throw error;
    }
    throw new Error("the request was answered");
  };

  const until = async (reached: () => boolean) => {
    const deadline = Date.now() + 3_000;
    while (!reached()) {
      if (Date.now() > deadline) throw new Error("never happened");
      await Bun.sleep(5);
    }
  };

  beforeAll(() => {
    terminal = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) => {
        const url = new URL(request.url);
        requests.push(url);
        return respond(url);
      },
    });
  });

  beforeEach(() => {
    requests = [];
    respond = csv;
    process.env.THETADATA_URL = `http://127.0.0.1:${terminal.port}`;
    delete process.env.THETADATA_CONCURRENCY;
  });

  afterEach(() => {
    restore("THETADATA_URL", saved.url);
    restore("THETADATA_CONCURRENCY", saved.concurrency);
  });

  afterAll(() => terminal.stop(true));

  test("returns the fills the terminal sends", async () => {
    expect(await fetchFills(query)).toEqual([DOCUMENTED]);
  });

  test("asks for the whole chain without a contract", async () => {
    await fetchFills(query);
    expect(requests).toHaveLength(1);
    const [url] = requests;
    expect(url?.pathname).toBe("/v3/option/history/trade_quote");
    expect(Object.fromEntries(url?.searchParams ?? [])).toMatchObject({
      symbol: "AAPL",
      expiration: "*",
      strike: "*",
      right: "both",
      start_time: "09:30:00.000",
      end_time: "10:00:00.000",
      format: "csv",
    });
    expect(url?.searchParams.get("date")?.replaceAll("-", "")).toBe("20241104");
  });

  test.each(["call", "put"] as const)("asks for one %s", async (side) => {
    await fetchFills({
      ...query,
      contract: { expiry: "2024-11-08", side, strike: 222.5 },
    });
    const parameters = requests[0]?.searchParams;
    expect(parameters?.get("symbol")).toBe("AAPL");
    expect(parameters?.get("expiration")).toBe("2024-11-08");
    expect(Number(parameters?.get("strike"))).toBe(222.5);
    expect(parameters?.get("right")).toBe(side);
  });

  test("reads status 472 as no trades", async () => {
    respond = () => new Response("No data found", { status: 472 });
    expect(await fetchFills(query)).toEqual([]);
  });

  test("status 471 is final", async () => {
    respond = () => new Response("Not on this plan", { status: 471 });
    expect((await refusal(fetchFills(query))).transient).toBe(false);
  }, 20_000);

  test.each([500, 503])(
    "status %d may pass",
    async (status) => {
      respond = () => new Response("down", { status });
      expect((await refusal(fetchFills(query))).transient).toBe(true);
    },
    20_000,
  );

  test("an unreachable terminal is unavailable", async () => {
    const gone = Bun.serve({ port: 0, fetch: csv });
    process.env.THETADATA_URL = `http://127.0.0.1:${gone.port}`;
    await gone.stop(true);
    expect(await refusal(fetchFills(query))).toBeInstanceOf(AltUnavailable);
  }, 20_000);

  test("without a terminal the tape is off", async () => {
    expect(tapeConfigured()).toBe(true);
    delete process.env.THETADATA_URL;
    expect(tapeConfigured()).toBe(false);
    expect((await refusal(fetchFills(query))).status).toBe(503);
    expect(requests).toHaveLength(0);
  });

  describe("under load", () => {
    let running: string[] = [];
    let peak = 0;
    let release = () => {};

    beforeEach(() => {
      running = [];
      peak = 0;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      respond = async (url) => {
        const symbol = url.searchParams.get("symbol") ?? "";
        running.push(symbol);
        peak = Math.max(peak, running.length);
        await gate;
        running.splice(running.indexOf(symbol), 1);
        return csv();
      };
    });

    test("runs four requests at once and no more", async () => {
      const all = Array.from({ length: 12 }, () => fetchFills(query));
      try {
        await until(() => running.length === 4);
        await Bun.sleep(100);
        expect(running).toHaveLength(4);
      } finally {
        release();
        await Promise.allSettled(all);
      }
      expect(peak).toBe(4);
      expect(await Promise.all(all)).toEqual(
        Array.from({ length: 12 }, () => [DOCUMENTED]),
      );
    });

    test("background requests leave a slot a foreground one takes at once", async () => {
      const all = Array.from({ length: 12 }, () =>
        fetchFills({ ...query, root: "SLOW" }, true),
      );
      try {
        await until(() => running.length === 3);
        await Bun.sleep(100);
        expect(running).toEqual(["SLOW", "SLOW", "SLOW"]);
        all.push(fetchFills({ ...query, root: "NOW" }));
        await until(() => running.includes("NOW"));
        expect(running).toHaveLength(4);
      } finally {
        release();
        await Promise.allSettled(all);
      }
      expect(peak).toBe(4);
      expect(await Promise.all(all)).toHaveLength(13);
    });

    test("waiting foreground requests do not let background ones take the last slot", async () => {
      const foreground = Array.from({ length: 2 }, () =>
        fetchFills({ ...query, root: "NOW" }),
      );
      const all = [
        ...foreground,
        ...Array.from({ length: 6 }, () =>
          fetchFills({ ...query, root: "SLOW" }, true),
        ),
      ];
      try {
        await until(() => running.length === 3);
        await Bun.sleep(100);
        expect([...running].sort()).toEqual(["NOW", "NOW", "SLOW"]);
      } finally {
        release();
        await Promise.allSettled(all);
      }
      expect(await Promise.all(all)).toHaveLength(8);
    });

    test("failed requests give their slot back", async () => {
      release();
      respond = () => new Response("Not on this plan", { status: 471 });
      await Promise.all(
        Array.from({ length: 8 }, () => refusal(fetchFills(query))),
      );
      respond = csv;
      expect(await fetchFills(query)).toEqual([DOCUMENTED]);
      expect(await fetchFills(query, true)).toEqual([DOCUMENTED]);
    }, 20_000);
  });
});
