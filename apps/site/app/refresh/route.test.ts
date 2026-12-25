import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { SITE_SECRET_HEADER } from "@repo/schemas/site";
import * as nextCache from "next/cache";

const revalidateTagMock = mock(
  (_tag: string, _profile: string | { expire?: number }) => {
    return;
  },
);

mock.module("next/cache", () => ({
  ...nextCache,
  revalidateTag: revalidateTagMock,
}));

const { CONTENT_TAG } = await import("@/lib/content");
const { POST } = await import("./route");

const original = process.env.REVALIDATE_SECRET;

function setSecret(value: string | undefined) {
  if (value === undefined) delete process.env.REVALIDATE_SECRET;
  else process.env.REVALIDATE_SECRET = value;
}

function refresh(headers: Record<string, string> = {}): Request {
  return new Request("https://denizlg24.com/refresh", {
    method: "POST",
    headers,
  });
}

beforeEach(() => {
  setSecret("site-secret");
  revalidateTagMock.mockClear();
});

afterAll(() => setSecret(original));

describe("POST /refresh", () => {
  test("expires the content at once for the admin", async () => {
    const response = await POST(
      refresh({ [SITE_SECRET_HEADER]: "site-secret" }),
    );

    expect(response.status).toBe(200);
    expect(revalidateTagMock.mock.calls).toEqual([
      [CONTENT_TAG, { expire: 0 }],
    ]);
  });

  test.each([
    ["no secret", {}],
    ["an empty secret", { [SITE_SECRET_HEADER]: "" }],
    [
      "a wrong secret of the same length",
      { [SITE_SECRET_HEADER]: "site-secreT" },
    ],
    ["a shorter secret", { [SITE_SECRET_HEADER]: "site" }],
  ])("refuses %s and revalidates nothing", async (_case, headers) => {
    const response = await POST(refresh(headers));

    expect(response.status).toBe(401);
    expect(revalidateTagMock).not.toHaveBeenCalled();
  });

  test.each([
    ["no secret", {}],
    ["an empty secret", { [SITE_SECRET_HEADER]: "" }],
    ["any secret", { [SITE_SECRET_HEADER]: "site-secret" }],
    ["the word undefined", { [SITE_SECRET_HEADER]: "undefined" }],
  ])("refuses %s while none is configured", async (_case, headers) => {
    setSecret(undefined);

    const response = await POST(refresh(headers));

    expect(response.status).toBe(401);
    expect(revalidateTagMock).not.toHaveBeenCalled();
  });
});
