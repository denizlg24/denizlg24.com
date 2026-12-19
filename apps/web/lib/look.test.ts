import { afterEach, describe, expect, test } from "bun:test";
import {
  DEFAULT_LOOK,
  isLook,
  LOOK_PARAM,
  LOOK_STORAGE_KEY,
  LOOKS,
  type Look,
  lookBootScript,
  NARROW_DEFAULT_LOOK,
  NARROW_QUERY,
  pathTakesLook,
  resolveLook,
} from "./look";

const EXPECTED_LOOKS: readonly ["pixel", "simple"] = LOOKS;

describe("look constants", () => {
  test("LOOKS is exactly pixel, simple in that order", () => {
    expect([...EXPECTED_LOOKS]).toEqual(["pixel", "simple"]);
    expect(LOOKS).toHaveLength(2);
  });

  test("forest is no longer among the looks", () => {
    const names: readonly string[] = LOOKS;
    expect(names.includes("forest")).toBe(false);
  });

  test("the default look is pixel", () => {
    const fallback: Look = DEFAULT_LOOK;
    expect(fallback).toBe("pixel");
  });

  test("the narrow-viewport default look is simple", () => {
    const narrowFallback: Look = NARROW_DEFAULT_LOOK;
    expect(narrowFallback).toBe("simple");
  });

  test("the narrow media query is max-width 640px", () => {
    expect(NARROW_QUERY).toBe("(max-width: 640px)");
  });

  test("the storage key is a non-empty string", () => {
    expect(typeof LOOK_STORAGE_KEY).toBe("string");
    expect(LOOK_STORAGE_KEY.length).toBeGreaterThan(0);
  });

  test("the query parameter is named look", () => {
    expect(LOOK_PARAM).toBe("look");
  });
});

describe("isLook", () => {
  test.each(["pixel", "simple"])("accepts %p", (value) => {
    expect(isLook(value)).toBe(true);
  });

  test("rejects forest, which is no longer a look", () => {
    expect(isLook("forest")).toBe(false);
  });

  test.each([
    "Pixel",
    "PIXEL",
    "Simple",
    "FOREST",
    "",
    " pixel",
    "pixel ",
    "neon",
    "look",
  ])("rejects the string %p", (value) => {
    expect(isLook(value)).toBe(false);
  });

  test.each([
    ["a number", 0],
    ["NaN", Number.NaN],
    ["null", null],
    ["undefined", undefined],
    ["true", true],
    ["an object", { look: "pixel" }],
    ["an array", ["pixel"]],
    ["a boxed string", new String("pixel")],
  ] as const)("rejects %s", (_label, value) => {
    expect(isLook(value)).toBe(false);
  });

  test("narrows the type to Look", () => {
    const candidate: unknown = "simple";
    if (!isLook(candidate)) throw new Error("expected a look");
    const narrowed: Look = candidate;
    expect(narrowed).toBe("simple");
  });
});

describe("resolveLook", () => {
  test("a valid param wins over a valid stored value", () => {
    expect(resolveLook({ param: "pixel", stored: "simple" })).toBe("pixel");
    expect(resolveLook({ param: "simple", stored: "pixel" })).toBe("simple");
  });

  test("a valid param wins when nothing is stored", () => {
    expect(resolveLook({ param: "simple", stored: null })).toBe("simple");
    expect(resolveLook({ param: "simple", stored: undefined })).toBe("simple");
  });

  test("falls back to the stored value when no param is given", () => {
    expect(resolveLook({ param: null, stored: "simple" })).toBe("simple");
    expect(resolveLook({ param: undefined, stored: "pixel" })).toBe("pixel");
  });

  test("ignores an invalid param and uses the stored value", () => {
    expect(resolveLook({ param: "neon", stored: "simple" })).toBe("simple");
  });

  test("ignores an empty-string param and uses the stored value", () => {
    expect(resolveLook({ param: "", stored: "simple" })).toBe("simple");
  });

  test("ignores a differently-cased param", () => {
    expect(resolveLook({ param: "Simple", stored: "pixel" })).toBe("pixel");
  });

  test("a stored forest from before the change resolves to pixel", () => {
    expect(resolveLook({ param: null, stored: "forest" })).toBe("pixel");
    expect(resolveLook({ param: undefined, stored: "forest" })).toBe("pixel");
  });

  test("a forest param is ignored in favour of a valid stored value", () => {
    expect(resolveLook({ param: "forest", stored: "simple" })).toBe("simple");
  });

  test("a forest param with nothing stored falls back to pixel", () => {
    expect(resolveLook({ param: "forest", stored: null })).toBe("pixel");
  });

  test("a forest param over a stored forest falls back to pixel", () => {
    expect(resolveLook({ param: "forest", stored: "forest" })).toBe("pixel");
  });

  test("falls back to pixel when both are invalid", () => {
    expect(resolveLook({ param: "neon", stored: "retro" })).toBe("pixel");
  });

  test("falls back to pixel when both are absent", () => {
    expect(resolveLook({ param: null, stored: null })).toBe("pixel");
    expect(resolveLook({ param: undefined, stored: undefined })).toBe("pixel");
  });

  test("falls back to pixel when the param is absent and stored is invalid", () => {
    expect(resolveLook({ param: null, stored: "SIMPLE" })).toBe("pixel");
  });

  test("matches the precedence rule for every param/stored combination", () => {
    const candidates: ReadonlyArray<string | null | undefined> = [
      "forest",
      "pixel",
      "simple",
      "neon",
      "",
      "Pixel",
      null,
      undefined,
    ];
    const reference = (
      param: string | null | undefined,
      stored: string | null | undefined,
    ): Look => {
      if (param === "pixel" || param === "simple") return param;
      if (stored === "pixel" || stored === "simple") return stored;
      return "pixel";
    };
    for (const param of candidates) {
      for (const stored of candidates) {
        expect({ param, stored, look: resolveLook({ param, stored }) }).toEqual(
          { param, stored, look: reference(param, stored) },
        );
      }
    }
  });
});

describe("resolveLook on a narrow viewport", () => {
  test("defaults to simple when nothing valid is given", () => {
    expect(resolveLook({ param: null, stored: null, narrow: true })).toBe(
      "simple",
    );
    expect(
      resolveLook({ param: undefined, stored: undefined, narrow: true }),
    ).toBe("simple");
  });

  test("a stale stored forest gives simple on a phone", () => {
    expect(resolveLook({ param: null, stored: "forest", narrow: true })).toBe(
      "simple",
    );
  });

  test("invalid param and stored values give simple on a phone", () => {
    expect(resolveLook({ param: "neon", stored: "retro", narrow: true })).toBe(
      "simple",
    );
    expect(resolveLook({ param: "forest", stored: null, narrow: true })).toBe(
      "simple",
    );
  });

  test("a stored pixel wins on a phone: the visitor chose the full version", () => {
    expect(resolveLook({ param: null, stored: "pixel", narrow: true })).toBe(
      "pixel",
    );
  });

  test("a pixel param wins on a phone", () => {
    expect(resolveLook({ param: "pixel", stored: null, narrow: true })).toBe(
      "pixel",
    );
    expect(
      resolveLook({ param: "pixel", stored: "simple", narrow: true }),
    ).toBe("pixel");
  });

  test("an invalid param on a phone falls back to the stored pixel", () => {
    expect(resolveLook({ param: "neon", stored: "pixel", narrow: true })).toBe(
      "pixel",
    );
  });

  test("narrow false behaves like the wide default", () => {
    expect(resolveLook({ param: null, stored: null, narrow: false })).toBe(
      "pixel",
    );
  });

  test("omitting narrow means not narrow", () => {
    expect(resolveLook({ param: null, stored: null })).toBe("pixel");
    expect(resolveLook({ param: "neon", stored: "forest" })).toBe("pixel");
  });

  test("matches the precedence rule for every param/stored/narrow combination", () => {
    const candidates: ReadonlyArray<string | null | undefined> = [
      "forest",
      "pixel",
      "simple",
      "neon",
      "",
      "Pixel",
      null,
      undefined,
    ];
    const reference = (
      param: string | null | undefined,
      stored: string | null | undefined,
      narrow: boolean,
    ): Look => {
      if (param === "pixel" || param === "simple") return param;
      if (stored === "pixel" || stored === "simple") return stored;
      return narrow ? "simple" : "pixel";
    };
    for (const narrow of [true, false]) {
      for (const param of candidates) {
        for (const stored of candidates) {
          expect({
            param,
            stored,
            narrow,
            look: resolveLook({ param, stored, narrow }),
          }).toEqual({
            param,
            stored,
            narrow,
            look: reference(param, stored, narrow),
          });
        }
      }
    }
  });
});

describe("pathTakesLook", () => {
  test.each([
    "/admin",
    "/admin/",
    "/admin/dashboard",
    "/admin/dashboard/x",
    "/pdf-preview",
    "/pdf-preview/abc",
    "/auth",
    "/auth/login",
    "/auth/callback/x",
  ])("refuses the private path %p", (pathname) => {
    expect(pathTakesLook(pathname)).toBe(false);
  });

  test.each(["/", "/blog", "/blog/some-post", "/projects/123"])(
    "accepts the public path %p",
    (pathname) => {
      expect(pathTakesLook(pathname)).toBe(true);
    },
  );

  test.each([
    "/administrator",
    "/admins",
    "/authors",
    "/auth-help",
    "/pdf-previews",
  ])(
    "accepts %p, which only shares a prefix with a private path",
    (pathname) => {
      expect(pathTakesLook(pathname)).toBe(true);
    },
  );

  test("a private segment deeper in a public path does not make it private", () => {
    expect(pathTakesLook("/blog/admin")).toBe(true);
  });
});

type BootEnv = {
  search?: string;
  pathname?: string;
  stored?: Record<string, string>;
  framed?: boolean;
  storage?: "ok" | "getter-throws" | "methods-throw";
  viewport?: "missing" | "narrow" | "wide" | "throws";
};

type BootResult = {
  look: string | undefined;
  storage: Map<string, string>;
  writes: Array<[string, string]>;
  mediaQueries: string[];
};

type MediaQueryStub = {
  matches: boolean;
  media: string;
  onchange: null;
  addListener(): void;
  removeListener(): void;
  addEventListener(): void;
  removeEventListener(): void;
  dispatchEvent(): boolean;
};

const INSTALLED_GLOBALS = [
  "document",
  "location",
  "window",
  "top",
  "localStorage",
  "matchMedia",
] as const;

function uninstallGlobals(): void {
  for (const name of INSTALLED_GLOBALS) {
    Reflect.deleteProperty(globalThis, name);
  }
}

afterEach(uninstallGlobals);

function runBootScript(env: BootEnv = {}): BootResult {
  const dataset: Record<string, string | undefined> = {};
  const storage = new Map<string, string>(Object.entries(env.stored ?? {}));
  const writes: Array<[string, string]> = [];
  const mode = env.storage ?? "ok";
  const pathname = env.pathname ?? "/";
  const search = env.search ?? "";
  const viewport = env.viewport ?? "missing";
  const mediaQueries: string[] = [];

  const storageFailure = () => new Error("SecurityError: storage disabled");
  const localStorageStub = {
    getItem(key: string): string | null {
      if (mode === "methods-throw") throw storageFailure();
      return storage.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      if (mode === "methods-throw") throw storageFailure();
      writes.push([key, String(value)]);
      storage.set(key, String(value));
    },
    removeItem(key: string): void {
      if (mode === "methods-throw") throw storageFailure();
      storage.delete(key);
    },
  };

  const documentStub = {
    documentElement: {
      dataset,
      setAttribute(name: string, value: string): void {
        if (name === "data-look") dataset.look = String(value);
      },
    },
  };

  const define = (name: string, descriptor: PropertyDescriptor) =>
    Object.defineProperty(globalThis, name, {
      configurable: true,
      ...descriptor,
    });

  define("document", { value: documentStub, writable: true });
  define("location", {
    value: {
      pathname,
      search,
      href: `https://denizlg24.com${pathname}${search}`,
    },
    writable: true,
  });
  define("window", { value: globalThis, writable: true });
  define("top", { value: env.framed ? {} : globalThis, writable: true });
  define("localStorage", {
    get() {
      if (mode === "getter-throws") throw storageFailure();
      return localStorageStub;
    },
  });

  if (viewport !== "missing") {
    const matchMediaStub = (query: string): MediaQueryStub => {
      mediaQueries.push(String(query));
      if (viewport === "throws") throw new Error("matchMedia unavailable");
      return {
        matches: viewport === "narrow" && query === NARROW_QUERY,
        media: String(query),
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent: () => false,
      };
    };
    define("matchMedia", { value: matchMediaStub, writable: true });
  }

  try {
    new Function(lookBootScript)();
  } finally {
    uninstallGlobals();
  }

  return { look: dataset.look, storage, writes, mediaQueries };
}

describe("lookBootScript", () => {
  test("is a non-empty string", () => {
    expect(typeof lookBootScript).toBe("string");
    expect(lookBootScript.trim().length).toBeGreaterThan(0);
  });

  test("applies pixel when there is no param and nothing stored", () => {
    expect(runBootScript().look).toBe("pixel");
  });

  test("applies a valid query param", () => {
    expect(runBootScript({ search: "?look=simple" }).look).toBe("simple");
  });

  test("reads the look param among other query params", () => {
    expect(runBootScript({ search: "?ref=x&look=simple&y=2" }).look).toBe(
      "simple",
    );
  });

  test("applies the stored look when there is no param", () => {
    const result = runBootScript({ stored: { [LOOK_STORAGE_KEY]: "simple" } });
    expect(result.look).toBe("simple");
    expect(result.storage.get(LOOK_STORAGE_KEY)).toBe("simple");
  });

  test("a valid param wins over the stored look", () => {
    const result = runBootScript({
      search: "?look=pixel",
      stored: { [LOOK_STORAGE_KEY]: "simple" },
    });
    expect(result.look).toBe("pixel");
  });

  test("reads storage only under LOOK_STORAGE_KEY", () => {
    const otherKey = `${LOOK_STORAGE_KEY}-other`;
    const result = runBootScript({ stored: { [otherKey]: "simple" } });
    expect(result.look).toBe("pixel");
  });

  test("ignores an invalid param and falls back to the stored look", () => {
    const result = runBootScript({
      search: "?look=neon",
      stored: { [LOOK_STORAGE_KEY]: "simple" },
    });
    expect(result.look).toBe("simple");
  });

  test("ignores a differently-cased param", () => {
    const result = runBootScript({
      search: "?look=Pixel",
      stored: { [LOOK_STORAGE_KEY]: "simple" },
    });
    expect(result.look).toBe("simple");
  });

  test("ignores an invalid stored look", () => {
    const result = runBootScript({ stored: { [LOOK_STORAGE_KEY]: "neon" } });
    expect(result.look).toBe("pixel");
  });

  test("a visitor with forest still stored gets pixel", () => {
    const result = runBootScript({ stored: { [LOOK_STORAGE_KEY]: "forest" } });
    expect(result.look).toBe("pixel");
  });

  test("a forest param is ignored in favour of the stored look", () => {
    const result = runBootScript({
      search: "?look=forest",
      stored: { [LOOK_STORAGE_KEY]: "simple" },
    });
    expect(result.look).toBe("simple");
  });

  test("a forest param with nothing stored applies pixel and saves nothing", () => {
    const result = runBootScript({ search: "?look=forest" });
    expect(result.look).toBe("pixel");
    expect(result.writes.some(([, value]) => value === "forest")).toBe(false);
    expect(result.storage.get(LOOK_STORAGE_KEY)).not.toBe("forest");
  });

  test("a forest param does not overwrite the stored look", () => {
    const result = runBootScript({
      search: "?look=forest",
      stored: { [LOOK_STORAGE_KEY]: "simple" },
    });
    expect(result.storage.get(LOOK_STORAGE_KEY)).toBe("simple");
    expect(result.writes.some(([, value]) => value === "forest")).toBe(false);
  });

  test("falls back to pixel when param and stored look are both invalid", () => {
    const result = runBootScript({
      search: "?look=neon",
      stored: { [LOOK_STORAGE_KEY]: "retro" },
    });
    expect(result.look).toBe("pixel");
  });

  test("saves a valid param when the page is top-level", () => {
    const result = runBootScript({ search: "?look=simple" });
    expect(result.storage.get(LOOK_STORAGE_KEY)).toBe("simple");
    expect(result.writes).toContainEqual([LOOK_STORAGE_KEY, "simple"]);
  });

  test("a saved param replaces the previously stored look", () => {
    const result = runBootScript({
      search: "?look=pixel",
      stored: { [LOOK_STORAGE_KEY]: "simple" },
    });
    expect(result.storage.get(LOOK_STORAGE_KEY)).toBe("pixel");
  });

  test("a valid param replaces a stale stored forest", () => {
    const result = runBootScript({
      search: "?look=simple",
      stored: { [LOOK_STORAGE_KEY]: "forest" },
    });
    expect(result.look).toBe("simple");
    expect(result.storage.get(LOOK_STORAGE_KEY)).toBe("simple");
  });

  test("does not save an invalid param", () => {
    const result = runBootScript({
      search: "?look=neon",
      stored: { [LOOK_STORAGE_KEY]: "simple" },
    });
    expect(result.storage.get(LOOK_STORAGE_KEY)).toBe("simple");
    expect(result.writes.some(([, value]) => value === "neon")).toBe(false);
  });

  test("does not save an invalid param when nothing was stored", () => {
    const result = runBootScript({ search: "?look=neon" });
    expect(result.storage.get(LOOK_STORAGE_KEY)).not.toBe("neon");
    expect(result.writes.some(([, value]) => value === "neon")).toBe(false);
  });

  test("applies a valid param inside a frame without saving it", () => {
    const result = runBootScript({
      search: "?look=simple",
      stored: { [LOOK_STORAGE_KEY]: "pixel" },
      framed: true,
    });
    expect(result.look).toBe("simple");
    expect(result.writes).toEqual([]);
    expect(result.storage.get(LOOK_STORAGE_KEY)).toBe("pixel");
  });

  test("inside a frame with nothing stored, a valid param is applied but not saved", () => {
    const result = runBootScript({ search: "?look=simple", framed: true });
    expect(result.look).toBe("simple");
    expect(result.writes).toEqual([]);
    expect(result.storage.has(LOOK_STORAGE_KEY)).toBe(false);
  });

  test("inside a frame without a param, the stored look still applies", () => {
    const result = runBootScript({
      stored: { [LOOK_STORAGE_KEY]: "simple" },
      framed: true,
    });
    expect(result.look).toBe("simple");
  });

  test.each([
    "/admin",
    "/admin/",
    "/admin/dashboard/x",
    "/pdf-preview",
    "/pdf-preview/abc",
    "/auth",
    "/auth/login",
  ])("sets nothing and saves nothing on the private path %p", (pathname) => {
    const result = runBootScript({
      pathname,
      search: "?look=pixel",
      stored: { [LOOK_STORAGE_KEY]: "simple" },
    });
    expect(result.look).toBeUndefined();
    expect(result.writes).toEqual([]);
    expect(result.storage.get(LOOK_STORAGE_KEY)).toBe("simple");
  });

  test("sets nothing on a private path even with nothing stored and no param", () => {
    const result = runBootScript({ pathname: "/admin/dashboard" });
    expect(result.look).toBeUndefined();
    expect(result.writes).toEqual([]);
  });

  test.each(["/administrator", "/authors", "/pdf-previews"])(
    "treats %p as public: applies and saves the param",
    (pathname) => {
      const result = runBootScript({ pathname, search: "?look=simple" });
      expect(result.look).toBe("simple");
      expect(result.storage.get(LOOK_STORAGE_KEY)).toBe("simple");
    },
  );

  test("applies the look on a deep public path", () => {
    const result = runBootScript({
      pathname: "/projects/123",
      stored: { [LOOK_STORAGE_KEY]: "simple" },
    });
    expect(result.look).toBe("simple");
  });

  test("applies a valid param without throwing when accessing localStorage throws", () => {
    let result: BootResult | undefined;
    expect(() => {
      result = runBootScript({
        search: "?look=simple",
        storage: "getter-throws",
      });
    }).not.toThrow();
    expect(result?.look).toBe("simple");
  });

  test("applies pixel without throwing when accessing localStorage throws and there is no param", () => {
    let result: BootResult | undefined;
    expect(() => {
      result = runBootScript({ storage: "getter-throws" });
    }).not.toThrow();
    expect(result?.look).toBe("pixel");
  });

  test("applies pixel without throwing when localStorage throws and the param is invalid", () => {
    let result: BootResult | undefined;
    expect(() => {
      result = runBootScript({
        search: "?look=forest",
        storage: "getter-throws",
      });
    }).not.toThrow();
    expect(result?.look).toBe("pixel");
  });

  test("applies a valid param without throwing when localStorage methods throw", () => {
    let result: BootResult | undefined;
    expect(() => {
      result = runBootScript({
        search: "?look=simple",
        storage: "methods-throw",
      });
    }).not.toThrow();
    expect(result?.look).toBe("simple");
  });

  test("applies pixel without throwing when localStorage methods throw and there is no param", () => {
    let result: BootResult | undefined;
    expect(() => {
      result = runBootScript({ storage: "methods-throw" });
    }).not.toThrow();
    expect(result?.look).toBe("pixel");
  });

  test("agrees with an independent precedence rule for every param/stored combination", () => {
    const params: ReadonlyArray<string | null> = [
      "forest",
      "pixel",
      "simple",
      "neon",
      "",
      null,
    ];
    const storedValues: ReadonlyArray<string | null> = [
      "forest",
      "pixel",
      "simple",
      "retro",
      null,
    ];
    const reference = (param: string | null, stored: string | null): Look => {
      if (param === "pixel" || param === "simple") return param;
      if (stored === "pixel" || stored === "simple") return stored;
      return "pixel";
    };
    for (const param of params) {
      for (const stored of storedValues) {
        const result = runBootScript({
          search:
            param === null ? "" : `?${LOOK_PARAM}=${encodeURIComponent(param)}`,
          stored: stored === null ? {} : { [LOOK_STORAGE_KEY]: stored },
        });
        expect({ param, stored, look: result.look }).toEqual({
          param,
          stored,
          look: reference(param, stored),
        });
      }
    }
  });
});

describe("lookBootScript on a narrow viewport", () => {
  test("asks matchMedia about NARROW_QUERY", () => {
    const result = runBootScript({ viewport: "narrow" });
    expect(result.mediaQueries).toContain(NARROW_QUERY);
  });

  test("applies simple on a narrow viewport with no param and nothing stored", () => {
    expect(runBootScript({ viewport: "narrow" }).look).toBe("simple");
  });

  test("applies pixel when the narrow query does not match", () => {
    expect(runBootScript({ viewport: "wide" }).look).toBe("pixel");
  });

  test("a stale stored forest gives simple on a narrow viewport", () => {
    const result = runBootScript({
      viewport: "narrow",
      stored: { [LOOK_STORAGE_KEY]: "forest" },
    });
    expect(result.look).toBe("simple");
  });

  test("an invalid param and stored value give simple on a narrow viewport", () => {
    const result = runBootScript({
      viewport: "narrow",
      search: "?look=neon",
      stored: { [LOOK_STORAGE_KEY]: "retro" },
    });
    expect(result.look).toBe("simple");
  });

  test("a stored pixel wins on a narrow viewport", () => {
    const result = runBootScript({
      viewport: "narrow",
      stored: { [LOOK_STORAGE_KEY]: "pixel" },
    });
    expect(result.look).toBe("pixel");
  });

  test("a pixel param wins on a narrow viewport", () => {
    const result = runBootScript({ viewport: "narrow", search: "?look=pixel" });
    expect(result.look).toBe("pixel");
  });

  test("a stored simple wins on a wide viewport", () => {
    const result = runBootScript({
      viewport: "wide",
      stored: { [LOOK_STORAGE_KEY]: "simple" },
    });
    expect(result.look).toBe("simple");
  });

  test("a simple param wins on a wide viewport", () => {
    const result = runBootScript({ viewport: "wide", search: "?look=simple" });
    expect(result.look).toBe("simple");
  });

  test("never saves the narrow default", () => {
    const result = runBootScript({ viewport: "narrow" });
    expect(result.look).toBe("simple");
    expect(result.writes).toEqual([]);
    expect(result.storage.has(LOOK_STORAGE_KEY)).toBe(false);
  });

  test("does not overwrite a stale stored forest with the narrow default", () => {
    const result = runBootScript({
      viewport: "narrow",
      stored: { [LOOK_STORAGE_KEY]: "forest" },
    });
    expect(result.writes).toEqual([]);
    expect(result.storage.get(LOOK_STORAGE_KEY)).toBe("forest");
  });

  test("still saves a valid param on a narrow viewport when top-level", () => {
    const result = runBootScript({ viewport: "narrow", search: "?look=pixel" });
    expect(result.writes).toEqual([[LOOK_STORAGE_KEY, "pixel"]]);
    expect(result.storage.get(LOOK_STORAGE_KEY)).toBe("pixel");
  });

  test("does not save a valid param on a narrow viewport when framed", () => {
    const result = runBootScript({
      viewport: "narrow",
      search: "?look=pixel",
      framed: true,
    });
    expect(result.look).toBe("pixel");
    expect(result.writes).toEqual([]);
  });

  test("sets nothing and writes nothing on a private path on a narrow viewport", () => {
    const result = runBootScript({ viewport: "narrow", pathname: "/admin" });
    expect(result.look).toBeUndefined();
    expect(result.writes).toEqual([]);
  });

  test("treats a missing matchMedia as not narrow", () => {
    let result: BootResult | undefined;
    expect(() => {
      result = runBootScript({ viewport: "missing" });
    }).not.toThrow();
    expect(result?.look).toBe("pixel");
  });

  test("treats a throwing matchMedia as not narrow, without throwing", () => {
    let result: BootResult | undefined;
    expect(() => {
      result = runBootScript({ viewport: "throws" });
    }).not.toThrow();
    expect(result?.look).toBe("pixel");
  });

  test("a throwing matchMedia does not stop a valid param from applying and saving", () => {
    const result = runBootScript({
      viewport: "throws",
      search: "?look=simple",
    });
    expect(result.look).toBe("simple");
    expect(result.storage.get(LOOK_STORAGE_KEY)).toBe("simple");
  });

  test("applies simple on a narrow viewport when localStorage throws and there is no param", () => {
    let result: BootResult | undefined;
    expect(() => {
      result = runBootScript({ viewport: "narrow", storage: "getter-throws" });
    }).not.toThrow();
    expect(result?.look).toBe("simple");
  });

  test("agrees with an independent precedence rule for every param/stored/viewport combination", () => {
    const params: ReadonlyArray<string | null> = [
      "forest",
      "pixel",
      "simple",
      "neon",
      null,
    ];
    const storedValues: ReadonlyArray<string | null> = [
      "forest",
      "pixel",
      "simple",
      "retro",
      null,
    ];
    const viewports: ReadonlyArray<"narrow" | "wide" | "missing" | "throws"> = [
      "narrow",
      "wide",
      "missing",
      "throws",
    ];
    const reference = (
      param: string | null,
      stored: string | null,
      narrow: boolean,
    ): Look => {
      if (param === "pixel" || param === "simple") return param;
      if (stored === "pixel" || stored === "simple") return stored;
      return narrow ? "simple" : "pixel";
    };
    for (const viewport of viewports) {
      for (const param of params) {
        for (const stored of storedValues) {
          const result = runBootScript({
            viewport,
            search:
              param === null
                ? ""
                : `?${LOOK_PARAM}=${encodeURIComponent(param)}`,
            stored: stored === null ? {} : { [LOOK_STORAGE_KEY]: stored },
          });
          expect({ viewport, param, stored, look: result.look }).toEqual({
            viewport,
            param,
            stored,
            look: reference(param, stored, viewport === "narrow"),
          });
        }
      }
    }
  });
});
