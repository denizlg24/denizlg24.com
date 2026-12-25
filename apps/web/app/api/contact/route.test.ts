import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import { SITE_CLIENT_IP_HEADER, SITE_SECRET_HEADER } from "@repo/schemas/site";
import { NextRequest } from "next/server";

const checkRateLimitMock = mock(async (_key: string) => ({
  allowed: true,
  resetMs: 0,
}));
const createContactMock = mock(async (_data: { ipAddress: string }) => ({
  ticketId: "TICKET-123",
}));
const sendContactConfirmationMock = mock(async () => ({ success: true }));
const sendToSlackMock = mock(async () => ({ success: true }));

mock.module("@/lib/rate-limit", () => ({ checkRateLimit: checkRateLimitMock }));
mock.module("@/lib/contacts", () => ({ createContact: createContactMock }));
mock.module("@/lib/resend", () => ({
  sendContactConfirmation: sendContactConfirmationMock,
}));
mock.module("@/lib/send-contact-to-slack", () => ({
  sendToSlack: sendToSlackMock,
}));

const { POST } = await import("./route");

const originalSecret = process.env.REVALIDATE_SECRET;

function buildRequest(
  body: unknown,
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest("http://localhost/api/contact", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...headers },
  });
}

const validBody = {
  name: "Jane Doe",
  email: "jane@example.com",
  message: "This is a sufficiently long contact message.",
};

beforeEach(() => {
  checkRateLimitMock.mockReset();
  checkRateLimitMock.mockResolvedValue({ allowed: true, resetMs: 0 });
  createContactMock.mockReset();
  createContactMock.mockResolvedValue({ ticketId: "TICKET-123" });
  sendContactConfirmationMock.mockReset();
  sendContactConfirmationMock.mockResolvedValue({ success: true });
  sendToSlackMock.mockReset();
  sendToSlackMock.mockResolvedValue({ success: true });
  process.env.REVALIDATE_SECRET = "site-secret";
  spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => mock.restore());

afterAll(() => {
  if (originalSecret === undefined) delete process.env.REVALIDATE_SECRET;
  else process.env.REVALIDATE_SECRET = originalSecret;
});

describe("POST /api/contact", () => {
  test("happy path returns 201 with ticket and emailSent", async () => {
    const response = await POST(buildRequest(validBody));

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      success: true,
      message: "Contact form submitted successfully",
      ticketId: "TICKET-123",
      emailSent: true,
    });
    expect(createContactMock).toHaveBeenCalledTimes(1);
  });

  test("rate limited returns 429 with Retry-After and skips createContact", async () => {
    checkRateLimitMock.mockResolvedValue({
      allowed: false,
      resetMs: 3_600_000,
    });

    const response = await POST(buildRequest(validBody));

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("3600");
    expect(createContactMock).not.toHaveBeenCalled();
  });

  test("invalid body returns 400 and skips createContact", async () => {
    const response = await POST(
      buildRequest({ name: "Jane Doe", message: "too short" }),
    );

    expect(response.status).toBe(400);
    expect(createContactMock).not.toHaveBeenCalled();
  });

  test("downstream failure returns 500", async () => {
    createContactMock.mockRejectedValue(new Error("db down"));

    const response = await POST(buildRequest(validBody));

    expect(response.status).toBe(500);
  });

  test("emailSent reflects a failed confirmation send", async () => {
    sendContactConfirmationMock.mockResolvedValue({ success: false });

    const response = await POST(buildRequest(validBody));

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      success: true,
      emailSent: false,
    });
  });

  test("limits and records the visitor the site vouches for", async () => {
    const response = await POST(
      buildRequest(validBody, {
        [SITE_CLIENT_IP_HEADER]: "203.0.113.1",
        [SITE_SECRET_HEADER]: "site-secret",
        "cf-connecting-ip": "203.0.113.2",
      }),
    );

    expect(response.status).toBe(201);
    expect(checkRateLimitMock.mock.calls.map(([key]) => key)).toEqual([
      "contact:203.0.113.1",
    ]);
    expect(createContactMock.mock.calls[0]?.[0].ipAddress).toBe("203.0.113.1");
  });

  test("limits and records the connecting address when the secret is wrong", async () => {
    await POST(
      buildRequest(validBody, {
        [SITE_CLIENT_IP_HEADER]: "203.0.113.1",
        [SITE_SECRET_HEADER]: "guess",
        "cf-connecting-ip": "203.0.113.2",
      }),
    );

    expect(checkRateLimitMock.mock.calls.map(([key]) => key)).toEqual([
      "contact:203.0.113.2",
    ]);
    expect(createContactMock.mock.calls[0]?.[0].ipAddress).toBe("203.0.113.2");
  });

  test("limits and records an unknown address without address headers", async () => {
    await POST(buildRequest(validBody));

    expect(checkRateLimitMock.mock.calls.map(([key]) => key)).toEqual([
      "contact:unknown",
    ]);
    expect(createContactMock.mock.calls[0]?.[0].ipAddress).toBe("unknown");
  });

  test.each<[string, Record<string, string>]>([
    ["the site secret", { [SITE_SECRET_HEADER]: "site-secret" }],
    ["no secret", {}],
    ["a wrong secret", { [SITE_SECRET_HEADER]: "guess" }],
  ])(
    "notifies Slack once about a message sent with %s",
    async (_case, headers) => {
      const response = await POST(buildRequest(validBody, headers));

      expect(response.status).toBe(201);
      expect(sendToSlackMock).toHaveBeenCalledTimes(1);
      expect(sendToSlackMock).toHaveBeenCalledWith({
        name: "Jane Doe",
        email: "jane@example.com",
        message: "This is a sufficiently long contact message.",
        ticketId: "TICKET-123",
      });
    },
  );

  test("notifies Slack when the site has no secret configured", async () => {
    delete process.env.REVALIDATE_SECRET;

    const response = await POST(buildRequest(validBody));

    expect(response.status).toBe(201);
    expect(sendToSlackMock).toHaveBeenCalledTimes(1);
  });

  test("does not notify Slack about a rate limited message", async () => {
    checkRateLimitMock.mockResolvedValue({ allowed: false, resetMs: 1000 });

    const response = await POST(buildRequest(validBody));

    expect(response.status).toBe(429);
    expect(sendToSlackMock).not.toHaveBeenCalled();
  });

  test("does not notify Slack about an invalid message", async () => {
    const response = await POST(
      buildRequest({ name: "Jane Doe", message: "too short" }),
    );

    expect(response.status).toBe(400);
    expect(sendToSlackMock).not.toHaveBeenCalled();
  });

  test("still accepts the message when the Slack call rejects", async () => {
    sendToSlackMock.mockRejectedValue(new Error("slack down"));

    const response = await POST(buildRequest(validBody));

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      success: true,
      ticketId: "TICKET-123",
      emailSent: true,
    });
  });

  test("still accepts the message when Slack reports a failure", async () => {
    sendToSlackMock.mockResolvedValue({ success: false });

    const response = await POST(buildRequest(validBody));

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      success: true,
      ticketId: "TICKET-123",
      emailSent: true,
    });
  });
});
