import { enquirySchema, notifyEnquiry, saveEnquiry } from "@/lib/enquiries";
import { allow } from "@/lib/redis";

const clientKey = (request: Request) =>
  request.headers.get("cf-connecting-ip") ||
  request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
  "unknown";

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Send the form as JSON." }, { status: 400 });
  }
  if (
    body &&
    typeof body === "object" &&
    "website" in body &&
    typeof body.website === "string" &&
    body.website.trim()
  )
    return Response.json({ ok: true });

  const parsed = enquirySchema.safeParse(body);
  if (!parsed.success)
    return Response.json(
      {
        error:
          parsed.error.issues[0]?.message ?? "Check the form and try again.",
        field: parsed.error.issues[0]?.path[0],
      },
      { status: 422 },
    );
  if (!(await allow(`enquiry:${clientKey(request)}`, 5, 60 * 60_000)))
    return Response.json(
      { error: "Too many enquiries from here. Try again in an hour." },
      { status: 429 },
    );

  const enquiry = await saveEnquiry(parsed.data);
  await notifyEnquiry(enquiry);
  return Response.json({ ok: true });
}
