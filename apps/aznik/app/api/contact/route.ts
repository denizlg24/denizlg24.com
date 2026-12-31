import { contactInputSchema } from "@repo/schemas";
import { SITE_CLIENT_IP_HEADER, SITE_SECRET_HEADER } from "@repo/schemas/site";

const MAX_BYTES = 32 * 1024;
const FAILED = "Your message did not go through. Please try again later.";

const messageSchema = contactInputSchema
  .omit({ source: true })
  .required({ topic: true });

function visitorAddress(headers: Headers) {
  return (
    headers.get("cf-connecting-ip")?.trim() ||
    headers.get("x-forwarded-for")?.split(",")[0]?.trim()
  );
}

/** Hands the message to the admin API, which stores it and answers the sender. */
export async function POST(request: Request) {
  const body = await request.text();
  if (new TextEncoder().encode(body).byteLength > MAX_BYTES)
    return Response.json(
      { error: "Your message is too long." },
      { status: 413 },
    );

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }
  const parsed = messageSchema.safeParse(json);
  if (!parsed.success)
    return Response.json(
      { error: "Please fill in your interest, name, email and message." },
      { status: 400 },
    );

  const headers = new Headers({ "content-type": "application/json" });
  const agent = request.headers.get("user-agent");
  if (agent) headers.set("user-agent", agent);
  const secret = process.env.REVALIDATE_SECRET?.trim();
  const address = visitorAddress(request.headers);
  if (secret && address) {
    headers.set(SITE_SECRET_HEADER, secret);
    headers.set(SITE_CLIENT_IP_HEADER, address);
  }

  const admin = process.env.ADMIN_ORIGIN || "https://admin.denizlg24.com";
  try {
    const response = await fetch(new URL("/api/contact", admin), {
      method: "POST",
      headers,
      body: JSON.stringify({ ...parsed.data, source: "aznik" }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 429)
      return Response.json(
        { error: "Too many messages. Please try again in an hour." },
        { status: 429 },
      );
    if (!response.ok) throw new Error(`The API answered ${response.status}`);
    const result: { ticketId?: string } = await response.json();
    if (!result.ticketId) throw new Error("The API gave no ticket");
    return Response.json({ reference: result.ticketId }, { status: 201 });
  } catch (error) {
    console.error("Failed to pass on a message:", error);
    return Response.json({ error: FAILED }, { status: 502 });
  }
}
