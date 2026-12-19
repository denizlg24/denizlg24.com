import { describe, expect, it } from "bun:test";

import {
  createHostReader,
  type FileReader,
  parseLoadavg,
  parseMeminfo,
  parsePressure,
} from "./host";

const MEMORY_PRESSURE = [
  "some avg10=12.50 avg60=3.25 avg300=1.00 total=987654",
  "full avg10=4.75 avg60=1.50 avg300=0.25 total=123456",
  "",
].join("\n");

const CPU_PRESSURE_SOME_ONLY =
  "some avg10=55.00 avg60=20.00 avg300=5.00 total=555\n";

const MEMINFO = [
  "MemTotal:       16777216 kB",
  "MemFree:         1048576 kB",
  "MemAvailable:    8388608 kB",
  "Buffers:          204800 kB",
  "Cached:          4194304 kB",
  "",
].join("\n");

const LOADAVG = "0.52 1.25 2.75 3/1234 56789\n";

describe("parsePressure", () => {
  it("reads avg10 of the some and full lines", () => {
    expect(parsePressure(MEMORY_PRESSURE)).toEqual({ some: 12.5, full: 4.75 });
  });

  it("reads full as null when only the some line is present", () => {
    expect(parsePressure(CPU_PRESSURE_SOME_ONLY)).toEqual({
      some: 55,
      full: null,
    });
  });

  it("returns null for empty input", () => {
    expect(parsePressure("")).toBeNull();
  });

  it("returns null for text that is not a pressure file", () => {
    expect(parsePressure("hello world\n")).toBeNull();
  });

  it("returns null for a some line with an unreadable avg10", () => {
    expect(
      parsePressure("some avg10=abc avg60=0.00 avg300=0.00 total=0\n"),
    ).toBeNull();
  });
});

describe("parseMeminfo", () => {
  it("converts MemTotal and MemAvailable from kB to MB", () => {
    expect(parseMeminfo(MEMINFO)).toEqual({
      totalMb: 16384,
      availableMb: 8192,
    });
  });

  it("returns null when MemAvailable is missing", () => {
    expect(parseMeminfo("MemTotal:       16777216 kB\n")).toBeNull();
  });

  it("returns null when MemTotal is missing", () => {
    expect(parseMeminfo("MemAvailable:    8388608 kB\n")).toBeNull();
  });

  it("returns null for empty input", () => {
    expect(parseMeminfo("")).toBeNull();
  });

  it("returns null for garbage", () => {
    expect(parseMeminfo("MemTotal: lots\nMemAvailable: some\n")).toBeNull();
  });
});

describe("parseLoadavg", () => {
  it("reads the one, five and fifteen minute averages", () => {
    expect(parseLoadavg(LOADAVG)).toEqual({
      one: 0.52,
      five: 1.25,
      fifteen: 2.75,
    });
  });

  it("returns null for empty input", () => {
    expect(parseLoadavg("")).toBeNull();
  });

  it("returns null for non-numeric fields", () => {
    expect(parseLoadavg("a b c 1/2 3\n")).toBeNull();
  });
});

function fakeProc(files: Record<string, string>): FileReader {
  return async (path) => {
    for (const [suffix, contents] of Object.entries(files)) {
      if (path.endsWith(suffix)) return contents;
    }
    throw new Error(`ENOENT: ${path}`);
  };
}

describe("createHostReader", () => {
  it("reads pressure, memory and load through the injected reader", async () => {
    const read = createHostReader(
      fakeProc({
        "pressure/cpu": CPU_PRESSURE_SOME_ONLY,
        "pressure/memory": MEMORY_PRESSURE,
        "pressure/io":
          "some avg10=1.00 avg60=0.00 avg300=0.00 total=1\nfull avg10=0.50 avg60=0.00 avg300=0.00 total=1\n",
        meminfo: MEMINFO,
        loadavg: LOADAVG,
      }),
    );
    expect(await read()).toEqual({
      pressure: {
        cpu: { some: 55, full: null },
        memory: { some: 12.5, full: 4.75 },
        io: { some: 1, full: 0.5 },
      },
      memory: { totalMb: 16384, availableMb: 8192 },
      load: { one: 0.52, five: 1.25, fifteen: 2.75 },
    });
  });

  it("yields null fields when the reader throws", async () => {
    const read = createHostReader(async () => {
      throw new Error("ENOENT: no /proc on this system");
    });
    expect(await read()).toEqual({
      pressure: { cpu: null, memory: null, io: null },
      memory: null,
      load: null,
    });
  });

  it("yields null fields when the reader throws synchronously", async () => {
    const read = createHostReader((path) => {
      throw new Error(`ENOENT: ${path}`);
    });
    expect(await read()).toEqual({
      pressure: { cpu: null, memory: null, io: null },
      memory: null,
      load: null,
    });
  });

  it("keeps the files it could read when others are missing", async () => {
    const read = createHostReader(fakeProc({ loadavg: LOADAVG }));
    expect(await read()).toEqual({
      pressure: { cpu: null, memory: null, io: null },
      memory: null,
      load: { one: 0.52, five: 1.25, fifteen: 2.75 },
    });
  });
});
