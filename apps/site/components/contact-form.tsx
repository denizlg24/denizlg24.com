"use client";

import Link from "next/link";
import { type FormEvent, useState } from "react";

type State =
  | { kind: "idle" | "sending" }
  | { kind: "sent"; ticketId: string }
  | { kind: "failed"; message: string };

const FAILED = "Your message did not go through. Please try again later.";

export function ContactForm() {
  const [state, setState] = useState<State>({ kind: "idle" });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setState({ kind: "sending" });
    try {
      const response = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: String(data.get("name")).trim(),
          email: String(data.get("email")).trim(),
          message: String(data.get("message")).trim(),
        }),
      });
      const result: { ticketId?: string; error?: string } =
        await response.json();
      if (!response.ok || !result.ticketId) {
        setState({ kind: "failed", message: result.error ?? FAILED });
        return;
      }
      form.reset();
      setState({ kind: "sent", ticketId: result.ticketId });
    } catch {
      setState({ kind: "failed", message: FAILED });
    }
  }

  if (state.kind === "sent") {
    return (
      <div role="status">
        <p className="lede">
          Sent. A confirmation is on its way to your inbox.
        </p>
        <p className="note">Reference {state.ticketId}</p>
        <button
          type="button"
          className="plain"
          onClick={() => setState({ kind: "idle" })}
        >
          Write another
        </button>
      </div>
    );
  }

  return (
    <form className="form" onSubmit={submit}>
      <div className="pair">
        <label>
          Name
          <input name="name" autoComplete="name" required minLength={2} />
        </label>
        <label>
          Email
          <input name="email" type="email" autoComplete="email" required />
        </label>
      </div>
      <label>
        Message
        <textarea name="message" required minLength={10} maxLength={2000} />
      </label>
      {state.kind === "failed" ? (
        <p className="fail" role="alert">
          {state.message}
        </p>
      ) : null}
      <button
        type="submit"
        className="button"
        disabled={state.kind === "sending"}
      >
        {state.kind === "sending" ? "Sending" : "Send message"}
      </button>
      <p className="note">
        What happens to it is in the{" "}
        <Link href="/privacy-policy">privacy policy</Link>.
      </p>
    </form>
  );
}
