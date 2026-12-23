"use client";

import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { ChevronRight, Paperclip, Wrench } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import type { Message, Part, Role } from "@/lib/conversation";
import { TextBlock } from "./text-block";

const ROLE_LABEL: Record<Role, string> = {
  system: "System",
  user: "User",
  assistant: "Assistant",
  tool: "Tool",
};
const LONG = 1_400;

function Fold({
  label,
  detail,
  open: initial = false,
  children,
}: {
  label: ReactNode;
  detail?: string;
  open?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(initial);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="-ml-1 flex w-full min-w-0 items-center gap-1.5 rounded-sm px-1 text-left text-xs text-muted-foreground hover:text-accent-strong focus-visible:bg-surface focus-visible:outline-none"
      >
        <ChevronRight
          className={cn(
            "size-3 shrink-0 transition-transform",
            open && "rotate-90",
          )}
        />
        <span className="shrink-0">{label}</span>
        {!open && detail ? (
          <span className="min-w-0 truncate opacity-75">{detail}</span>
        ) : null}
      </button>
      {open ? (
        <div className="border-l border-border pl-3">{children}</div>
      ) : null}
    </div>
  );
}

function Code({ text }: { text: string }) {
  return (
    <pre className="max-h-96 overflow-auto font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-accent-strong">
      {text}
    </pre>
  );
}

function LongText({ text, fold }: { text: string; fold: boolean }) {
  const [open, setOpen] = useState(!fold || text.length <= LONG);
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <TextBlock
        text={open ? text : `${text.slice(0, LONG / 2)}…`}
        className="w-full"
      />
      {open ? null : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="text-xs text-muted-foreground underline-offset-4 hover:text-accent-strong hover:underline"
        >
          {(text.length - LONG / 2).toLocaleString("en-GB")} more characters
        </button>
      )}
    </div>
  );
}

const firstLine = (text: string) => text.trim().split("\n", 1)[0] ?? "";

function PartView({
  part,
  role,
  current,
}: {
  part: Part;
  role: Role;
  current: boolean;
}) {
  switch (part.kind) {
    case "text":
      return <LongText text={part.text} fold={!current || role === "system"} />;
    case "reasoning":
      return (
        <Fold label="Reasoning" detail={firstLine(part.text)}>
          <p className="text-[13px] leading-relaxed whitespace-pre-wrap text-muted-foreground">
            {part.text}
          </p>
        </Fold>
      );
    case "tool_call":
      return (
        <Fold
          open={current}
          label={
            <span className="flex items-center gap-1.5 font-mono text-accent-strong">
              <Wrench className="size-3 text-muted-foreground" />
              {part.name}
            </span>
          }
          detail={part.arguments.replace(/\s+/g, " ")}
        >
          <Code text={part.arguments} />
        </Fold>
      );
    case "tool_result":
      return (
        <Fold
          label={
            <span className="font-mono">
              {part.name ?? part.id ?? "result"}
            </span>
          }
          detail={firstLine(part.text)}
        >
          <Code text={part.text} />
        </Fold>
      );
    case "attachment":
      return (
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <Paperclip className="size-3 shrink-0" />
          <span className="truncate">{part.label}</span>
        </span>
      );
    case "other":
      return (
        <Fold label={part.label}>
          <Code text={part.json} />
        </Fold>
      );
  }
}

export function Turn({
  message,
  current = false,
  aside,
}: {
  message: Message;
  /** The answer of this very request, not history. */
  current?: boolean;
  aside?: ReactNode;
}) {
  return (
    <li className="grid gap-x-4 gap-y-1.5 border-b border-border/60 py-3.5 sm:grid-cols-[5.5rem_minmax(0,1fr)]">
      <span
        className={cn(
          "text-[11px] leading-5 font-medium tracking-[0.08em] uppercase",
          current ? "text-accent-strong" : "text-muted-foreground",
        )}
      >
        {ROLE_LABEL[message.role]}
        {aside}
      </span>
      <div className="flex min-w-0 flex-col gap-2.5">
        {message.parts.map((part, index) => (
          <PartView
            key={index}
            part={part}
            role={message.role}
            current={current}
          />
        ))}
      </div>
    </li>
  );
}

/** The turns of one request, then what it answered. */
export function Conversation({
  traceId,
  messages,
  hidden,
  clipped,
  output,
}: {
  traceId: string;
  messages: Message[];
  hidden: number;
  clipped: boolean;
  output: Message | null;
}) {
  const [full, setFull] = useState<Message[] | null>(null);
  const [loading, setLoading] = useState(false);
  const shown = full ?? messages;
  const partial = full === null && (hidden > 0 || clipped);
  const headed = hidden > 0 || shown[0]?.role === "system" ? 1 : 0;

  const load = async () => {
    setLoading(true);
    try {
      const response = await fetch(`/api/traces/${traceId}/conversation`);
      if (!response.ok) throw new Error();
      const body: { messages: Message[] } = await response.json();
      setFull(body.messages);
    } catch {
      toast.error("The conversation did not load");
    } finally {
      setLoading(false);
    }
  };

  return (
    <ol className="-mt-3 flex flex-col">
      {shown.slice(0, headed).map((message, index) => (
        <Turn key={`head-${index}`} message={message} />
      ))}
      {partial ? (
        <li className="border-b border-border/60 py-1.5 sm:pl-[6.5rem]">
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2.5 text-muted-foreground"
            disabled={loading}
            onClick={() => void load()}
          >
            {hidden > 0 ? `${hidden} earlier turns` : "Uncut text"}
          </Button>
        </li>
      ) : null}
      {shown.slice(headed).map((message, index) => (
        <Turn key={`${full ? "full" : "tail"}-${index}`} message={message} />
      ))}
      {output ? <Turn message={output} current /> : null}
    </ol>
  );
}
