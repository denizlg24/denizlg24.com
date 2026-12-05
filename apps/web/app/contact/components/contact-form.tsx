"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2Icon, MailCheck, SendHorizonal, XCircle } from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { recordGameEvent } from "@/components/looks/game/progress-store";
import { StyledLink } from "@/components/styled-link";
import { sendToSlack } from "@/lib/send-contact-to-slack";
import { cn } from "@/lib/utils";

const MESSAGE_MAX = 2000;

const contactFormSchema = z.object({
  name: z.string().trim().min(2, "At least 2 characters"),
  email: z.email("That email doesn't look right"),
  message: z
    .string()
    .trim()
    .min(10, "A few more words, please")
    .max(MESSAGE_MAX, `Keep it under ${MESSAGE_MAX} characters`),
});

type ContactFormData = z.infer<typeof contactFormSchema>;
type Status =
  | { kind: "idle" }
  | { kind: "sent"; ticketId: string }
  | { kind: "failed"; message: string };

const starters = [
  ["Work", "Hi Deniz, I'd like to talk about a role at "],
  ["Project", "Hi Deniz, I have a project in mind: "],
  ["Feedback", "Hi Deniz, a thought about your site: "],
  ["Hello", "Hi Deniz, just wanted to say hello! "],
] as const;

const fieldLine =
  "w-full border-0 border-b-2 border-dashed border-border bg-transparent px-0 py-1.5 text-accent-strong placeholder:text-muted-foreground/60 focus:border-accent focus:outline-none";

export const ContactForm = () => {
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  const {
    register,
    handleSubmit,
    setValue,
    watch,
    setFocus,
    formState: { errors, isSubmitting },
    reset,
  } = useForm<ContactFormData>({
    resolver: zodResolver(contactFormSchema),
    defaultValues: { name: "", email: "", message: "" },
  });

  const name = watch("name");
  const message = watch("message");

  const onSubmit = async (data: ContactFormData) => {
    try {
      const response = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const result = await response.json();
      if (!response.ok) {
        setStatus({
          kind: "failed",
          message:
            result.error ||
            "There was a problem sending your message, try again later.",
        });
        return;
      }
      await sendToSlack({ ...data, ticketId: result.ticketId });
      setStatus({ kind: "sent", ticketId: result.ticketId });
      recordGameEvent({ kind: "flag", flag: "letter-sent" });
      reset();
    } catch {
      setStatus({
        kind: "failed",
        message: "There was a problem sending your message, try again later.",
      });
    }
  };

  const submitOnShortcut = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void handleSubmit(onSubmit)();
    }
  };

  if (status.kind !== "idle") {
    const sent = status.kind === "sent";
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex min-h-[28rem] flex-col items-center justify-center gap-5 border-2 border-border bg-surface/60 p-8 text-center animate-in fade-in slide-in-from-bottom-4 duration-500"
      >
        {sent ? (
          <MailCheck className="size-12 text-accent" aria-hidden />
        ) : (
          <XCircle className="size-12 text-destructive" aria-hidden />
        )}
        <h2 className="font-calistoga text-3xl text-accent-strong">
          {sent ? "Letter sent." : "It didn't go through."}
        </h2>
        <p className="max-w-sm text-sm text-muted-foreground">
          {sent
            ? "Thank you! A confirmation is on its way to your inbox."
            : status.message}
        </p>
        {sent ? (
          <p className="font-mono text-xs text-muted-foreground">
            ticket {status.ticketId}
          </p>
        ) : null}
        <button
          type="button"
          onClick={() => setStatus({ kind: "idle" })}
          className="mt-2 text-sm font-medium text-accent-strong underline decoration-accent underline-offset-4"
        >
          {sent ? "Write another" : "Try again"}
        </button>
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSubmit(onSubmit)}
      noValidate
      className="relative flex flex-col gap-6 border-2 border-border bg-surface/60 p-6 shadow-[6px_6px_0_var(--border)] sm:p-8"
    >
      <div className="grid gap-6 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
            From
          </span>
          <input
            {...register("name")}
            autoComplete="name"
            placeholder="Your name"
            aria-invalid={errors.name ? true : undefined}
            className={fieldLine}
          />
          {errors.name ? (
            <span className="text-xs text-destructive">
              {errors.name.message}
            </span>
          ) : null}
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
            Reply to
          </span>
          <input
            {...register("email")}
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            aria-invalid={errors.email ? true : undefined}
            className={fieldLine}
          />
          {errors.email ? (
            <span className="text-xs text-destructive">
              {errors.email.message}
            </span>
          ) : null}
        </label>
      </div>

      <div
        role="group"
        className="flex flex-wrap gap-2"
        aria-label="Start with"
      >
        {starters.map(([label, text]) => (
          <button
            key={label}
            type="button"
            onClick={() => {
              setValue("message", text, { shouldDirty: true });
              setFocus("message");
            }}
            className="border border-border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:border-accent hover:text-accent-strong"
          >
            {label}
          </button>
        ))}
      </div>

      <div className="flex flex-col gap-2">
        <p className="font-calistoga text-xl text-accent-strong">Dear Deniz,</p>
        <textarea
          {...register("message")}
          onKeyDown={submitOnShortcut}
          rows={8}
          maxLength={MESSAGE_MAX}
          aria-label="Message"
          aria-invalid={errors.message ? true : undefined}
          placeholder="Write your letter here…"
          className="w-full resize-none border-0 bg-[repeating-linear-gradient(to_bottom,transparent_0,transparent_31px,var(--border)_31px,var(--border)_32px)] bg-local px-0 text-base leading-8 text-accent-strong placeholder:text-muted-foreground/60 focus:outline-none"
        />
        <div className="flex items-center justify-between text-xs">
          <span className="text-destructive">{errors.message?.message}</span>
          <span
            className={cn(
              "tabular-nums text-muted-foreground",
              message.length > MESSAGE_MAX * 0.9 && "text-accent",
            )}
          >
            {message.length}/{MESSAGE_MAX}
          </span>
        </div>
        <p className="self-end font-calistoga text-lg text-accent-strong">
          — {name.trim() || "you"}
        </p>
      </div>

      <div className="flex flex-col-reverse items-start justify-between gap-4 border-t border-border pt-5 sm:flex-row sm:items-center">
        <p className="text-xs text-muted-foreground">
          By sending, you agree to the{" "}
          <StyledLink href="/privacy-policy">privacy policy</StyledLink>.
        </p>
        <button
          type="submit"
          disabled={isSubmitting}
          className="inline-flex h-9 items-center gap-2 border-2 border-accent-strong bg-accent px-4 text-sm font-medium text-primary-foreground shadow-[3px_3px_0_var(--accent-strong)] transition-transform hover:-translate-y-0.5 active:translate-y-0.5 active:shadow-none disabled:opacity-60"
        >
          {isSubmitting ? "Sending" : "Send letter"}
          {isSubmitting ? (
            <Loader2Icon className="size-4 animate-spin" aria-hidden />
          ) : (
            <SendHorizonal className="size-4" aria-hidden />
          )}
        </button>
      </div>
      <p className="-mt-3 hidden text-right text-[11px] text-muted-foreground sm:block">
        ⌘/Ctrl + Enter to send
      </p>
    </form>
  );
};
