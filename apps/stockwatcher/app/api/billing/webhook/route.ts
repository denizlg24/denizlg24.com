import { NextResponse } from "next/server";
import { handleWebhook } from "@/lib/billing/webhook";

export async function POST(request: Request) {
  // Signatures are over the exact bytes Stripe sent, so read the raw body.
  const body = await request.text();
  try {
    const outcome = await handleWebhook(
      body,
      request.headers.get("stripe-signature"),
    );
    return NextResponse.json(
      "error" in outcome
        ? { error: outcome.error }
        : { result: outcome.result },
      { status: outcome.status },
    );
  } catch (error) {
    console.error("Stripe webhook failed", {
      name: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json(
      { error: "Webhook processing failed." },
      { status: 500 },
    );
  }
}
