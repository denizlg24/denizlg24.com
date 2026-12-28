import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { latestAndroidRelease } from "./app-release";

const { preconnect } = globalThis.fetch;
const fetched = spyOn(globalThis, "fetch");
afterEach(() => {
  fetched.mockReset();
});

function github(answer: () => Response | Promise<Response>) {
  fetched.mockImplementation(
    Object.assign(async () => answer(), { preconnect }),
  );
}

/** GitHub's answer for these tags, in this order. */
function tagged(...names: string[]) {
  github(() =>
    Response.json(
      names.map((name) => ({
        ref: `refs/tags/${name}`,
        node_id: "REF_x",
        url: `https://api.github.com/repos/denizlg24/denizlg24.com/git/refs/tags/${name}`,
        object: { sha: "0".repeat(40), type: "commit", url: "https://x.test" },
      })),
    ),
  );
}

const apk = (version: string) => ({
  version,
  apkUrl: `https://github.com/denizlg24/denizlg24.com/releases/download/sobra-android-v${version}/Sobra-${version}.apk`,
});

describe("the latest Android release", () => {
  test("is the one there is, with its APK", async () => {
    tagged("sobra-android-v0.1.0");
    expect(await latestAndroidRelease()).toEqual({
      version: "0.1.0",
      apkUrl:
        "https://github.com/denizlg24/denizlg24.com/releases/download/sobra-android-v0.1.0/Sobra-0.1.0.apk",
    });
  });

  test("is asked of GitHub, for this repository's Android tags", async () => {
    tagged("sobra-android-v0.1.0");
    await latestAndroidRelease();
    expect(fetched).toHaveBeenCalledTimes(1);
    const [target] = fetched.mock.calls[0] ?? [];
    const url = new URL(target instanceof Request ? target.url : `${target}`);
    expect(url.origin).toBe("https://api.github.com");
    expect(url.href).toContain("denizlg24/denizlg24.com");
    expect(url.href).toContain("sobra-android-v");
  });

  test.each([
    ["0.9.0", "0.10.0"],
    ["0.0.9", "0.0.10"],
    ["9.0.0", "10.0.0"],
    ["0.99.99", "1.0.0"],
    ["1.2.10", "1.3.0"],
  ])("%s is older than %s, in either order", async (older, newer) => {
    tagged(`sobra-android-v${older}`, `sobra-android-v${newer}`);
    expect(await latestAndroidRelease()).toEqual(apk(newer));
    tagged(`sobra-android-v${newer}`, `sobra-android-v${older}`);
    expect(await latestAndroidRelease()).toEqual(apk(newer));
  });

  test("is found in the middle of many", async () => {
    tagged(
      ...["0.2.0", "0.10.1", "0.10.0", "1.0.2", "0.11.9", "1.0.1"].map(
        (version) => `sobra-android-v${version}`,
      ),
    );
    expect(await latestAndroidRelease()).toEqual(apk("1.0.2"));
  });

  const unusable = [
    "sobra-android-v1.0.0-beta",
    "sobra-android-vnext",
    "sobra-android-v",
    "sobra-android-v2",
    "sobra-android-v2.0",
    "sobra-android-v2.0.0.0",
    "sobra-android-v2..0",
    "sobra-android-v2.0.x",
    "sobra-android-vv2.0.0",
  ];

  test.each(unusable)("is never %s", async (tag) => {
    tagged(tag, "sobra-android-v0.1.0");
    expect(await latestAndroidRelease()).toEqual(apk("0.1.0"));
  });

  test("is null when no tag is usable", async () => {
    tagged(...unusable);
    expect(await latestAndroidRelease()).toBeNull();
    tagged();
    expect(await latestAndroidRelease()).toBeNull();
  });
});

describe("a bad answer from GitHub", () => {
  test.each([403, 404, 429, 500, 503])("rejects on %i", async (status) => {
    // A usable body, so only the status can be what is refused.
    github(() =>
      Response.json([{ ref: "refs/tags/sobra-android-v0.1.0" }], { status }),
    );
    await expect(latestAndroidRelease()).rejects.toThrow();
  });

  test.each([
    ["an object", '{"message":"Not Found"}'],
    ["null", "null"],
    ["entries without a ref", '[{"name":"sobra-android-v0.1.0"}]'],
    ["a ref that is not text", '[{"ref":1}]'],
    ["a list of names", '["refs/tags/sobra-android-v0.1.0"]'],
    ["a web page", "<html></html>"],
    ["nothing", ""],
  ])("rejects on %s", async (_, body) => {
    github(() => new Response(body));
    await expect(latestAndroidRelease()).rejects.toThrow();
  });

  test("rejects when it cannot be reached", async () => {
    github(() => Promise.reject(new TypeError("fetch failed")));
    await expect(latestAndroidRelease()).rejects.toThrow();
  });

  test("is not remembered once GitHub answers again", async () => {
    github(() => new Response("", { status: 500 }));
    await expect(latestAndroidRelease()).rejects.toThrow();
    tagged("sobra-android-v0.1.0");
    expect(await latestAndroidRelease()).toEqual(apk("0.1.0"));
  });
});
