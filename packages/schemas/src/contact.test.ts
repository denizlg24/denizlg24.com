import { describe, expect, it } from "bun:test";
import { blogUpdateSchema } from "./blog";
import {
  type ContactInput,
  contactInputSchema,
  contactSchema,
  contactTopicSchema,
} from "./contact";

const validContact = {
  _id: "665f1c2e9b1d8a0012345678",
  ticketId: "TICKET-001",
  name: "Jane Doe",
  email: "jane@example.com",
  message: "Hello, I would like to get in touch.",
  ipAddress: "203.0.113.7",
  userAgent: "Mozilla/5.0",
  status: "pending",
  emailSent: false,
  createdAt: "2026-06-11T10:00:00.000Z",
  updatedAt: "2026-06-11T10:00:00.000Z",
};

describe("contactSchema", () => {
  it("parses a valid contact entity", () => {
    const result = contactSchema.safeParse(validContact);
    expect(result.success).toBe(true);
  });

  it("fails when a required field is missing", () => {
    const { ticketId: _ticketId, ...withoutTicketId } = validContact;
    const result = contactSchema.safeParse(withoutTicketId);
    expect(result.success).toBe(false);
  });

  it("fails on an invalid status enum value", () => {
    const result = contactSchema.safeParse({
      ...validContact,
      status: "snoozed",
    });
    expect(result.success).toBe(false);
  });
});

describe("contactSchema origin fields", () => {
  it("reads a stored contact that has none of them", () => {
    expect(contactSchema.parse(validContact)).toEqual({
      ...validContact,
      status: "pending",
    });
  });

  it("keeps the topic, company and source of a stored contact", () => {
    const origin = {
      topic: "press",
      company: "Example Capital",
      source: "aznik",
    } satisfies Partial<ContactInput>;

    expect(contactSchema.parse({ ...validContact, ...origin })).toMatchObject(
      origin,
    );
  });
});

describe("contactInputSchema", () => {
  const input = {
    name: "Jane Doe",
    email: "jane@example.com",
    message: "Hello, I would like to get in touch.",
  } satisfies ContactInput;

  it("accepts a message without a topic, company or source", () => {
    expect(contactInputSchema.parse(input)).toEqual(input);
  });

  it("accepts a message with a topic, company and source", () => {
    const full = {
      ...input,
      topic: "investing",
      company: "Example Capital",
      source: "aznik",
    } satisfies ContactInput;

    expect(contactInputSchema.parse(full)).toEqual(full);
  });

  it("knows the five topics", () => {
    expect([...contactTopicSchema.options].sort()).toEqual([
      "collaborating",
      "early-access",
      "investing",
      "other",
      "press",
    ]);
  });

  it("trims the company", () => {
    expect(
      contactInputSchema.parse({ ...input, company: "  Example Capital \n" })
        .company,
    ).toBe("Example Capital");
  });

  it("accepts a company of 120 characters", () => {
    const company = "c".repeat(120);
    expect(contactInputSchema.parse({ ...input, company }).company).toBe(
      company,
    );
  });

  it("does not count the trimmed spaces towards the company's length", () => {
    const company = "c".repeat(120);
    expect(
      contactInputSchema.parse({ ...input, company: ` ${company} ` }).company,
    ).toBe(company);
  });

  it.each<[string, string, Record<string, string>]>([
    ["an unknown topic", "topic", { topic: "gossip" }],
    ["an unknown source", "source", { source: "portfolio" }],
    ["a company of 121 characters", "company", { company: "c".repeat(121) }],
  ])("rejects %s", (_case, field, extra) => {
    const result = contactInputSchema.safeParse({ ...input, ...extra });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map(({ path }) => path)).toEqual([[field]]);
  });
});

describe("blogUpdateSchema (plan 002 regression)", () => {
  it("accepts a whitelisted partial update", () => {
    const result = blogUpdateSchema.safeParse({
      title: "New title",
      isActive: true,
    });
    expect(result.success).toBe(true);
  });

  it("rejects unknown keys", () => {
    const result = blogUpdateSchema.safeParse({
      title: "New title",
      slug: "injected-slug",
    });
    expect(result.success).toBe(false);
  });
});
