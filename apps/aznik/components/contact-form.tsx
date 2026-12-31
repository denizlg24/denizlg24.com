"use client";

import type { ContactTopic } from "@repo/schemas";
import Link from "next/link";
import {
  type CSSProperties,
  type FormEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { TOPICS } from "@/lib/topics";

type State =
  | { kind: "idle" | "sending" }
  | { kind: "sent"; reference?: string }
  | { kind: "failed"; message: string };

const FAILED = "Your message did not go through. Please try again later.";

export function ContactForm({ topic }: { topic?: ContactTopic }) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const sent = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (state.kind === "sent") sent.current?.focus();
  }, [state]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (name: string) => String(data.get(name) ?? "").trim();
    setState({ kind: "sending" });
    try {
      const response = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topic: text("topic"),
          name: text("name"),
          email: text("email"),
          company: text("company") || undefined,
          message: text("message"),
        }),
      });
      const result: { reference?: string; error?: string } =
        await response.json();
      setState(
        response.ok
          ? { kind: "sent", reference: result.reference }
          : { kind: "failed", message: result.error ?? FAILED },
      );
    } catch {
      setState({ kind: "failed", message: FAILED });
    }
  }

  if (state.kind === "sent")
    return (
      <div className="sent" ref={sent} tabIndex={-1} role="status">
        <h2>Thank you</h2>
        <p>We will reply by email.</p>
        {state.reference ? <code>{state.reference}</code> : null}
      </div>
    );

  return (
    <form onSubmit={submit}>
      <fieldset>
        <legend>I’m interested in</legend>
        <div className="topics">
          {TOPICS.map(({ value, label }, index) => (
            <label key={value}>
              <input
                type="radio"
                name="topic"
                value={value}
                defaultChecked={value === topic}
                required
              />
              <span
                className="turn"
                style={{ "--figure": index + 1 } as CSSProperties}
              >
                <span />
                <span />
              </span>
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="fields">
        <label>
          Name
          <input
            name="name"
            autoComplete="name"
            required
            minLength={2}
            maxLength={120}
          />
        </label>
        <label>
          Email
          <input
            name="email"
            type="email"
            autoComplete="email"
            required
            maxLength={200}
          />
        </label>
        <label>
          <span>
            Company <small>optional</small>
          </span>
          <input name="company" autoComplete="organization" maxLength={120} />
        </label>
        <label className="wide">
          Message
          <textarea
            name="message"
            required
            minLength={10}
            maxLength={4000}
            rows={6}
          />
        </label>
      </div>
      {state.kind === "failed" ? (
        <p className="failed" role="alert">
          {state.message}
        </p>
      ) : null}
      <div className="send">
        <button
          className="action"
          type="submit"
          disabled={state.kind === "sending"}
        >
          {state.kind === "sending" ? "Sending" : "Send"}
        </button>
        <Link href="/privacy">Privacy</Link>
      </div>
    </form>
  );
}
