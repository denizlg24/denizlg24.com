"use client";

import { useState } from "react";

import { Dialog } from "@/components/dialog";
import { toast } from "@/components/toast";
import { call, messageOf } from "@/lib/api";

export function SaveTemplate({
  project,
  onClose,
  onDone,
}: {
  project: { id: string; name: string } | null;
  onClose: () => void;
  onDone?: () => void;
}) {
  return (
    <Dialog
      open={project !== null}
      onClose={onClose}
      title="Save as a template"
      size="small"
    >
      {project && (
        <Form
          project={project}
          onDone={() => {
            onClose();
            onDone?.();
          }}
        />
      )}
    </Dialog>
  );
}

function Form({
  project,
  onDone,
}: {
  project: { id: string; name: string };
  onDone: () => void;
}) {
  const [name, setName] = useState(project.name);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  return (
    <form
      className="named"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        try {
          await call(`/api/projects/${project.id}/duplicate`, {
            method: "POST",
            json: { name: name.trim(), isTemplate: true },
          });
          toast(`${name.trim()} is in your templates`);
          onDone();
        } catch (error) {
          setProblem(messageOf(error));
          setBusy(false);
        }
      }}
    >
      <label htmlFor="template-name">Template name</label>
      <input
        id="template-name"
        className="field"
        maxLength={100}
        // biome-ignore lint/a11y/noAutofocus: the dialog is this field
        autoFocus
        onFocus={(event) => event.target.select()}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <p className="note">
        A copy of the files as they are now. Later changes to the project stay
        out of it.
      </p>
      <p className="problem" role="alert">
        {problem}
      </p>
      <div className="row end">
        <button
          type="submit"
          className="button"
          disabled={busy || !name.trim()}
        >
          {busy ? "Saving…" : "Save template"}
        </button>
      </div>
    </form>
  );
}
