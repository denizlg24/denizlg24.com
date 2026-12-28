import "server-only";

import { AuthUnavailableError } from "@denizlg24/auth/server";
import { cookies } from "next/headers";
import { redirect, unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import type { z } from "zod";

import type { MemberRow } from "@/db/schema";
import { auth, bearerVerifier, isFamilyToken } from "@/lib/auth";
import { type Attended, BankError } from "@/lib/bank/enable-banking";
import { practiceSignIn, publicUrl } from "@/lib/config";
import { reason } from "@/lib/log";
import { findMember } from "@/lib/members";
import { PRACTICE_COOKIE, readPracticeToken } from "@/lib/practice";

/** An answer the caller can act on: `code` is the body's `error`. */
export class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

async function cookieSubject(): Promise<string | null> {
  if (practiceSignIn()) {
    return readPracticeToken((await cookies()).get(PRACTICE_COOKIE)?.value);
  }
  return (await auth.getSession())?.user.id ?? null;
}

/**
 * Phones send a bearer. The web app uses its cookie, and a cookie only writes
 * from the site itself: a route handler has no origin check of its own.
 */
async function requestSubject(request: Request): Promise<string> {
  const header = request.headers.get("authorization");
  if (header) {
    const practice = readPracticeToken(header.replace(/^Bearer /, ""));
    if (practice) return practice;
    const token = await bearerVerifier()
      .verifyRequest(request)
      .catch((error: unknown) => {
        if (error instanceof AuthUnavailableError) {
          throw new Refusal(503, "auth_unavailable");
        }
        throw error;
      });
    if (!token) throw new Refusal(401, "signed_out");
    if (!isFamilyToken(token)) throw new Refusal(403, "not_family");
    return token.userId;
  }
  const subject = await cookieSubject();
  if (!subject) throw new Refusal(401, "signed_out");
  if (
    request.method !== "GET" &&
    request.headers.get("origin") !== new URL(publicUrl()).origin
  ) {
    throw new Refusal(403, "wrong_origin");
  }
  return subject;
}

export async function requireSubject(request: Request): Promise<string> {
  await connection();
  return requestSubject(request);
}

type Params = Record<string, string>;

export interface Call<P extends Params> {
  request: Request;
  member: MemberRow;
  params: P;
  body<S extends z.ZodType>(schema: S): Promise<z.infer<S>>;
  query<S extends z.ZodType>(schema: S): z.infer<S>;
}

function parsed<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  // Postgres text cannot hold one, and says so with an error of its own.
  if (JSON.stringify(value)?.includes("\\u0000")) {
    throw new Refusal(400, "invalid");
  }
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  throw new Refusal(
    400,
    issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "invalid",
  );
}

export async function answer(work: () => Promise<unknown>): Promise<Response> {
  try {
    const result = await work();
    return result === undefined
      ? new Response(null, { status: 204 })
      : Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof Refusal) {
      return Response.json({ error: error.code }, { status: error.status });
    }
    unstable_rethrow(error);
    // Next would log the whole error, payments and all.
    console.error("[api]", reason(error));
    return error instanceof BankError
      ? Response.json({ error: "bank_unavailable" }, { status: 502 })
      : Response.json({ error: "failed" }, { status: 500 });
  }
}

/** A route for a signed-in, named member. Whatever it returns is the JSON. */
export function route<P extends Params = Params>(
  handler: (call: Call<P>) => Promise<unknown>,
) {
  return (request: Request, context: { params: Promise<P> }) =>
    answer(async () => {
      const subject = await requireSubject(request);
      const member = await findMember(subject);
      if (!member) throw new Refusal(409, "needs_name");
      return handler({
        request,
        member,
        params: await context.params,
        body: async (schema) =>
          parsed(schema, await request.json().catch(() => null)),
        query: (schema) =>
          parsed(schema, Object.fromEntries(new URL(request.url).searchParams)),
      });
    });
}

/** For pages: signed in and named, or sent to whichever step is missing. */
export async function pageMember(returnTo: string): Promise<MemberRow> {
  await connection();
  const subject = practiceSignIn()
    ? await cookieSubject()
    : (await auth.requireSession(returnTo)).user.id;
  if (!subject) redirect("/sign-in");
  const member = await findMember(subject);
  if (!member) redirect("/welcome");
  return member;
}

export async function pageSubject(): Promise<string> {
  await connection();
  const subject = practiceSignIn()
    ? await cookieSubject()
    : (await auth.requireSession("/")).user.id;
  if (!subject) redirect("/sign-in");
  return subject;
}

/** Who holds this browser, if anyone, for the bank's way back. */
export async function browserSubject(): Promise<string | null> {
  await connection();
  return cookieSubject().catch(() => null);
}

/** Postgres raises on a malformed uuid; to the caller it is simply not there. */
export function ownId(value: string): string {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
    throw new Refusal(404, "not_found");
  }
  return value;
}

export function attended(request: Request): Attended {
  return {
    ip:
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      "127.0.0.1",
    userAgent: request.headers.get("user-agent") ?? "Sobra",
  };
}
