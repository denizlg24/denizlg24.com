"use client";

import { useState } from "react";

import { Dialog } from "@/components/dialog";
import { call, messageOf } from "@/lib/api";

export function RenameProject({
  project,
  onClose,
  onDone,
}: {
  project: { id: string; name: string } | null;
  onClose: () => void;
  onDone: (name: string) => void;
}) {
  return (
    <Dialog
      open={project !== null}
      onClose={onClose}
      title="Rename"
      size="small"
    >
      {project && (
        <Form
          project={project}
          onDone={(name) => {
            onDone(name);
            onClose();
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
  onDone: (name: string) => void;
}) {
  const [name, setName] = useState(project.name);
  const [problem, setProblem] = useState("");
  return (
    <form
      className="named"
      onSubmit={async (event) => {
        event.preventDefault();
        try {
          await call(`/api/projects/${project.id}`, {
            method: "PATCH",
            json: { name: name.trim() },
          });
          onDone(name.trim());
        } catch (error) {
          setProblem(messageOf(error));
        }
      }}
    >
      <input
        className="field"
        aria-label="Name"
        maxLength={100}
        // biome-ignore lint/a11y/noAutofocus: the dialog is this field
        autoFocus
        onFocus={(event) => event.target.select()}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <p className="problem" role="alert">
        {problem}
      </p>
      <div className="row end">
        <button type="submit" className="button" disabled={!name.trim()}>
          Rename
        </button>
      </div>
    </form>
  );
}
