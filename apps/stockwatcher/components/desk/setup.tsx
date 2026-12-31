"use client";
import { useState, useSyncExternalStore } from "react";
import type { Save } from "@/components/forms";
import { api } from "@/components/shared";
import { Button } from "@/components/ui/button";
import { defaultDesk, type Desk as Layout } from "@/lib/desk";
import { localDesk, starters } from "@/lib/desk-setup";
import type { Workspace } from "@/lib/models";
import { Desk } from "./desk";

const subscribe = () => () => {};
const uuid = () => crypto.randomUUID();
export function DeskSetup({
  workspace,
  save,
  ai,
  open,
}: {
  workspace: Workspace;
  save: Save;
  ai: boolean;
  open: () => void;
}) {
  const ready = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  const [prompt, setPrompt] = useState("");
  const [draft, setDraft] = useState<Layout>();
  const [original] = useState(workspace.desk);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function suggest() {
    setBusy(true);
    setMessage("");
    try {
      if (ai)
        setDraft(
          await api<Layout>("/api/desk-setup", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ prompt }),
          }),
        );
      else setDraft(localDesk(prompt, uuid));
    } catch {
      setMessage(
        "AI is unavailable. Here’s an editable starter layout based on keywords.",
      );
      setDraft(localDesk(prompt, uuid));
    } finally {
      setBusy(false);
    }
  }
  async function finish(layout?: Layout) {
    setBusy(true);
    try {
      await save((current) => {
        if (layout && JSON.stringify(current.desk) !== JSON.stringify(original))
          throw new Error(
            "Your desk changed elsewhere. Reload to review it before saving.",
          );
        return {
          ...current,
          deskSetup: true,
          ...(layout
            ? {
                desk: layout,
                settings: { ...current.settings, home: "overview" as const },
              }
            : {}),
        };
      });
      if (layout) open();
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Unable to save. Try again.",
      );
      setBusy(false);
    }
  }
  const edit: Save = async (update) =>
    setDraft((current) => update({ ...workspace, desk: current }).desk);
  const inspect = () => setMessage("Open this item from your saved desk.");
  return (
    <main className="setup-page">
      <div className={draft ? "setup-preview" : "setup-intro"}>
        <div className="setup-heading">
          <span>Stockwatcher · Desk setup</span>
          <span>{draft ? "2 of 2" : "1 of 2"} · No credits used</span>
        </div>
        {draft ? (
          <>
            <div className="setup-actions">
              <h1>Preview your desk</h1>
              <Button
                disabled={!ready || busy}
                variant="ghost"
                onClick={() => {
                  setDraft(undefined);
                  setMessage("");
                }}
              >
                Back
              </Button>
              <Button
                disabled={busy || !draft.widgets.length}
                onClick={() => void finish(draft)}
              >
                Save and open desk
              </Button>
            </div>
            <p>
              {original ? "Saving replaces your desk layout. " : ""}Your books,
              watchlists and alerts stay unchanged.
            </p>
            {message && <p role="status">{message}</p>}
            <Desk
              preview
              workspace={{ ...workspace, desk: draft }}
              save={edit}
              refresh={false}
              aiEnabled={false}
              onOpenView={inspect}
              onOpenSymbol={inspect}
            />
          </>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void suggest();
            }}
          >
            <h1>
              <label htmlFor="desk-prompt">What do you watch first?</label>
            </h1>
            <p>
              {ai
                ? "Tell the AI which markets, companies or signals matter to you."
                : "Start with keywords or choose a suggestion."}{" "}
              You can edit the layout before saving.
            </p>
            <textarea
              id="desk-prompt"
              disabled={!ready || busy}
              maxLength={600}
              rows={4}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="Show me US growth, chip stocks and upcoming earnings…"
            />
            {starters.map((item) => (
              <button
                type="button"
                className="setup-example"
                disabled={!ready || busy}
                key={item}
                onClick={() => setPrompt(item)}
              >
                {item}
                <span aria-hidden>↗</span>
              </button>
            ))}
            {message && <p role="alert">{message}</p>}
            <div className="setup-actions">
              <Button
                type="button"
                variant="ghost"
                disabled={!ready || busy}
                onClick={() => void finish()}
              >
                Keep {original ? "my" : "default"} layout
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={!ready || busy}
                onClick={() => setDraft(original ?? defaultDesk(uuid))}
              >
                Customize manually
              </Button>
              <Button disabled={busy || !prompt.trim()} type="submit">
                {busy ? "Working…" : ai ? "Suggest with AI" : "Preview layout"}
              </Button>
            </div>
          </form>
        )}
      </div>
    </main>
  );
}
