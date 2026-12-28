import { afterEach, expect, spyOn, test } from "bun:test";
import { GET } from "./route";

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

async function expectPlainText(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get("content-type")).toStartWith("text/plain");
  expect(response.headers.get("location")).toBeNull();
  const text = await response.text();
  expect(text.trim()).not.toBe("");
  expect(text).not.toContain("<");
}

test("sends the phone to the newest APK, uncached", async () => {
  github(() =>
    Response.json([
      { ref: "refs/tags/sobra-android-v0.10.0" },
      { ref: "refs/tags/sobra-android-v0.9.0" },
    ]),
  );
  const response = await GET();
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe(
    "https://github.com/denizlg24/denizlg24.com/releases/download/sobra-android-v0.10.0/Sobra-0.10.0.apk",
  );
  expect(response.headers.get("cache-control")).toBe("no-store");
});

test("says so in plain text when nothing is published", async () => {
  github(() => Response.json([]));
  await expectPlainText(await GET(), 404);
  github(() => Response.json([{ ref: "refs/tags/sobra-android-vnext" }]));
  await expectPlainText(await GET(), 404);
});

test.each([
  ["refuses", () => new Response("rate limited", { status: 403 })],
  ["has no such page", () => new Response("Not Found", { status: 404 })],
  ["breaks", () => new Response("oops", { status: 500 })],
  ["answers something else", () => Response.json({ message: "hello" })],
  ["answers a web page", () => new Response("<html></html>")],
  [
    "cannot be reached",
    () => Promise.reject<Response>(new TypeError("fetch failed")),
  ],
])("is a 502 in plain text when GitHub %s", async (_, answer) => {
  github(answer);
  await expectPlainText(await GET(), 502);
});
