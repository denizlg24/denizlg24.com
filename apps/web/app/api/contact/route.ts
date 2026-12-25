import { contactInputSchema } from "@repo/schemas";
import { type NextRequest, NextResponse } from "next/server";
import { createContact } from "@/lib/contacts";
import { checkRateLimit } from "@/lib/rate-limit";
import { sendContactConfirmation } from "@/lib/resend";
import { sendToSlack } from "@/lib/send-contact-to-slack";
import { hasSiteSecret, visitorAddress } from "@/lib/site-request";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    const visitor = visitorAddress(request.headers);
    const { allowed, resetMs } = await checkRateLimit(`contact:${visitor}`, {
      maxRequests: 5,
      windowMs: 3_600_000,
    });
    if (!allowed) {
      return NextResponse.json(
        { error: "Too many submissions. Please try again later." },
        {
          status: 429,
          headers: { "Retry-After": String(Math.ceil(resetMs / 1000)) },
        },
      );
    }

    const validationResult = contactInputSchema.safeParse(body);
    if (!validationResult.success) {
      return NextResponse.json(
        { error: "Please provide a valid name, email and message." },
        { status: 400 },
      );
    }

    const { name, email, message } = validationResult.data;

    const userAgent = request.headers.get("user-agent") || "unknown";

    const contact = await createContact({
      name,
      email,
      message,
      ipAddress: visitor,
      userAgent,
    });

    // The old contact page notifies from the browser itself.
    if (hasSiteSecret(request.headers)) {
      await sendToSlack({
        name,
        email,
        message,
        ticketId: contact.ticketId,
      }).catch((error) => {
        console.error("Failed to notify Slack of a contact message:", error);
      });
    }

    const emailResult = await sendContactConfirmation({
      to: email,
      name,
      ticketId: contact.ticketId,
      message,
    });

    return NextResponse.json(
      {
        success: true,
        message: "Contact form submitted successfully",
        ticketId: contact.ticketId,
        emailSent: emailResult.success,
      },
      { status: 201 },
    );
  } catch (error) {
    console.error("Error submitting contact form:", error);
    return NextResponse.json(
      {
        error: "Failed to submit contact form",
      },
      { status: 500 },
    );
  }
}
