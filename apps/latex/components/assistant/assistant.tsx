"use client";

import { useChat } from "@ai-sdk/react";
import { lastAssistantMessageIsCompleteWithToolCalls } from "ai";
import { useEffect, useMemo, useRef, useState } from "react";
import { Streamdown } from "streamdown";

import { SendIcon, SettingsIcon, StopIcon } from "@/components/icons";
import type { AssistantMessage, EditorContext } from "@/lib/ai/assistant";
import { useChoice } from "@/lib/ai/choice";
import { runTool, type ToolHost } from "@/lib/ai/run-tool";
import { assistantTransport, chatProblem } from "@/lib/ai/transport";
import { baseName } from "@/lib/project/paths";
import type { ListedProposal, ProjectSnapshot } from "@/lib/project/view";

const STARTS = [
  "Fix what stops it typesetting",
  "Tighten the paragraph I have selected",
  "Find a citation for this claim",
];

export function Assistant({
  project,
  host,
  context,
  snapshot,
  shown,
  onSetup,
  onShow,
  onAccept,
  onReject,
}: {
  project: string;
  host: ToolHost;
  context: () => EditorContext;
  snapshot: ProjectSnapshot;
  shown: boolean;
  onSetup: () => void;
  onShow: (proposal: ListedProposal) => void;
  onAccept: (id: string) => Promise<void>;
  onReject: (id: string) => void;
}) {
  const choice = useChoice("assistant");
  const now = useRef({ host, context, choice });
  useEffect(() => {
    now.current = { host, context, choice };
  });
  const [input, setInput] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const transport = useMemo(
    () =>
      assistantTransport({
        project,
        choice: () => now.current.choice,
        context: () => now.current.context(),
      }),
    [project],
  );
  const { messages, sendMessage, addToolOutput, status, stop, error } =
    useChat<AssistantMessage>({
      transport,
      sendAutomaticallyWhen: ({ messages: all }) =>
        lastAssistantMessageIsCompleteWithToolCalls({ messages: all }) &&
        // A small model can circle; after this many steps a person decides.
        (all.at(-1)?.parts.filter((part) => part.type === "step-start")
          .length ?? 0) < 16,
      async onToolCall({ toolCall }) {
        if (toolCall.dynamic) return;
        const output = await runTool(now.current.host, toolCall);
        // Not awaited: the SDK runs this inside the turn it would wait for.
        void addToolOutput({
          tool: toolCall.toolName,
          toolCallId: toolCall.toolCallId,
          output,
        });
      },
    });
  const busy = status === "submitted" || status === "streaming";
  const open = snapshot.proposals.filter((entry) => entry.state === "open");
  const pathOf = (id: string) =>
    snapshot.files.find((file) => file.id === id)?.path ?? "a deleted file";

  useEffect(() => {
    if (shown && choice) field.current?.focus();
  }, [shown, choice]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [messages, open.length]);

  const send = (text: string) => {
    if (!text.trim() || busy) return;
    setInput("");
    void sendMessage({ text: text.trim() });
  };

  if (!choice)
    return (
      <div className="assistant-empty">
        <p>
          It reads the project and offers edits. You accept or reject each one.
        </p>
        <button type="button" className="button" onClick={onSetup}>
          Set up the assistant
        </button>
        <p className="note">
          With credits, your own API key, or a model on this computer.
        </p>
      </div>
    );

  return (
    <div className="assistant">
      <div className="assistant-log">
        {!messages.length && (
          <ul className="starts">
            {STARTS.map((text) => (
              <li key={text}>
                <button type="button" onClick={() => send(text)}>
                  {text}
                </button>
              </li>
            ))}
          </ul>
        )}
        {messages.map((message) => (
          <div
            key={message.id}
            className={message.role === "user" ? "turn asked" : "turn"}
          >
            {message.parts.map((part, index) => {
              const key = `${message.id}-${index}`;
              if (part.type === "text")
                return message.role === "user" ? (
                  <p key={key}>{part.text}</p>
                ) : (
                  <Streamdown key={key}>{part.text}</Streamdown>
                );
              const line = describeStep(part);
              return line ? (
                <p key={key} className="step">
                  {line}
                </p>
              ) : null;
            })}
          </div>
        ))}
        {status === "submitted" && <p className="step">Thinking…</p>}
        {error && (
          <p className="problem" role="alert">
            {chatProblem(error)}{" "}
            {choice.where === "credits" && (
              <a href="/credits" target="_blank" rel="noreferrer">
                Your credits
              </a>
            )}
          </p>
        )}
        {open.length > 0 && (
          <section className="edits" aria-label="Edits to decide">
            <h3>
              {open.length === 1 ? "1 edit" : `${open.length} edits`} to decide
            </h3>
            {open.map((proposal) => (
              <article key={proposal.id}>
                <button
                  type="button"
                  className="edit-show"
                  onClick={() => onShow(proposal)}
                >
                  <strong>{baseName(pathOf(proposal.file))}</strong>
                  {proposal.why}
                </button>
                {host.canWrite && (
                  <div className="row end">
                    <button
                      type="button"
                      className="quiet-button"
                      onClick={() => onReject(proposal.id)}
                    >
                      Reject
                    </button>
                    <button
                      type="button"
                      className="quiet-button strong"
                      onClick={() => onAccept(proposal.id)}
                    >
                      Accept
                    </button>
                  </div>
                )}
              </article>
            ))}
          </section>
        )}
        <div ref={end} />
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          send(input);
        }}
      >
        <textarea
          ref={field}
          rows={3}
          aria-label="Ask the assistant"
          placeholder="Ask about the project"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              send(input);
            }
          }}
        />
        <div className="row">
          <button
            type="button"
            className="quiet-button model"
            title="Change the model"
            onClick={onSetup}
          >
            <SettingsIcon />
            <span>{choice.name}</span>
          </button>
          {busy ? (
            <button
              type="button"
              className="icon-button"
              aria-label="Stop"
              onClick={() => stop()}
            >
              <StopIcon />
            </button>
          ) : (
            <button
              type="submit"
              className="icon-button send"
              aria-label="Send"
              disabled={!input.trim()}
            >
              <SendIcon />
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

function describeStep(part: AssistantMessage["parts"][number]): string | null {
  switch (part.type) {
    case "tool-list_files":
      return "Looked at the files";
    case "tool-read_file":
      return part.input?.path ? `Read ${part.input.path}` : null;
    case "tool-search":
      return part.input?.phrase ? `Searched for “${part.input.phrase}”` : null;
    case "tool-read_problems":
      return "Read the errors";
    case "tool-find_papers":
      return part.input?.query
        ? `Searched papers for “${part.input.query}”`
        : null;
    case "tool-propose_edit":
      if (part.state !== "output-available") return "Writing an edit…";
      return part.output.startsWith("Error")
        ? "Tried an edit that did not fit"
        : `Offered an edit to ${part.input.path}`;
    default:
      return null;
  }
}
