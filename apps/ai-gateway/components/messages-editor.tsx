"use client";

import type { ChatMessage } from "@repo/llm-core/contract";
import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useId } from "react";
import { issueText } from "@/lib/messages";

const ROLES = ["system", "user", "assistant"] as const;

/** Turns as a hairline-separated list: a role, its text, its place. */
export function MessagesEditor({
  value,
  onChange,
  minRows = 3,
}: {
  value: readonly ChatMessage[];
  onChange: (value: ChatMessage[]) => void;
  minRows?: number;
}) {
  const id = useId();
  const patch = (index: number, change: Partial<ChatMessage>) =>
    onChange(
      value.map((message, at) =>
        at === index ? { ...message, ...change } : message,
      ),
    );
  const move = (index: number, by: number) => {
    const next = [...value];
    const [message] = next.splice(index, 1);
    if (!message) return;
    next.splice(index + by, 0, message);
    onChange(next);
  };
  const last = value.at(-1);
  const issue = issueText(value);
  return (
    <div className="flex flex-col">
      <ol className="flex flex-col divide-y divide-border/60 border-y border-border/60">
        {value.map((message, index) => (
          <li
            key={index}
            className="group/turn grid gap-x-4 gap-y-1 py-2.5 sm:grid-cols-[6.5rem_minmax(0,1fr)]"
          >
            <div className="flex items-center justify-between gap-1 sm:flex-col sm:items-start sm:justify-start">
              <select
                aria-label={`Role of turn ${index + 1}`}
                value={message.role}
                onChange={(event) => {
                  const role = ROLES.find(
                    (entry) => entry === event.target.value,
                  );
                  if (role) patch(index, { role });
                }}
                className="-ml-1 h-7 cursor-pointer appearance-none rounded-md bg-transparent px-1 text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase outline-none hover:text-accent-strong focus-visible:bg-surface"
              >
                {ROLES.map((role) => (
                  <option key={role} value={role}>
                    {role}
                  </option>
                ))}
              </select>
              <span className="-ml-1.5 flex opacity-100 transition-opacity sm:opacity-0 sm:group-focus-within/turn:opacity-100 sm:group-hover/turn:opacity-100">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Move turn ${index + 1} up`}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Move turn ${index + 1} down`}
                  disabled={index === value.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Remove turn ${index + 1}`}
                  disabled={value.length === 1}
                  onClick={() =>
                    onChange(value.filter((_, at) => at !== index))
                  }
                >
                  <Trash2 />
                </Button>
              </span>
            </div>
            <textarea
              id={`${id}-${index}`}
              aria-label={`Text of turn ${index + 1}`}
              value={message.content}
              rows={minRows}
              spellCheck={false}
              onChange={(event) =>
                patch(index, { content: event.target.value })
              }
              className={cn(
                "field-sizing-content max-h-[32rem] w-full resize-none rounded-md bg-transparent py-1 text-[13px] leading-relaxed text-accent-strong outline-none placeholder:text-muted-foreground/60 focus:bg-surface/50 sm:px-2",
              )}
              placeholder={message.role === "system" ? "Instructions" : "Text"}
            />
          </li>
        ))}
      </ol>
      <div className="flex items-center gap-3 pt-1.5">
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2"
          onClick={() =>
            onChange([
              ...value,
              {
                role: last?.role === "user" ? "assistant" : "user",
                content: "",
              },
            ])
          }
        >
          <Plus />
          Turn
        </Button>
        {issue ? (
          <span role="alert" className="text-xs text-status-critical">
            {issue}
          </span>
        ) : null}
      </div>
    </div>
  );
}
