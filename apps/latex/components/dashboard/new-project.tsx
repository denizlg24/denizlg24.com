"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { type FormEvent, useMemo, useState } from "react";

import { Dialog } from "@/components/dialog";
import { SearchIcon } from "@/components/icons";
import { PdfThumb } from "@/components/pdf-thumb";
import { getJson, messageOf } from "@/lib/api";
import type { ProjectCard } from "@/lib/projects";
import { BOOKS, bookFor, type TemplateId } from "@/lib/templates";

interface Start {
  /** A built-in format, or the id of a saved template. */
  id: string;
  name: string;
  detail: string;
  cloth: string;
  saved: ProjectCard | null;
}

function startsFrom(templates: ProjectCard[]): Start[] {
  return [
    ...templates.map((saved) => ({
      id: saved.id,
      name: saved.name,
      detail: `${bookFor(saved.template).name}${saved.role === "owner" ? "" : ", shared with you"}`,
      cloth: bookFor(saved.template).cloth,
      saved,
    })),
    ...BOOKS.map((book) => ({
      id: book.id,
      name: book.name,
      detail: book.use,
      cloth: book.cloth,
      saved: null,
    })),
  ];
}

export function NewProject({
  open,
  start,
  templates,
  onClose,
}: {
  open: boolean;
  start: TemplateId | string;
  templates: ProjectCard[];
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onClose={onClose} title="New project">
      <NewProjectForm start={start} templates={templates} />
    </Dialog>
  );
}

export function NewProjectForm({
  start,
  templates,
}: {
  start: TemplateId | string;
  templates: ProjectCard[];
}) {
  const router = useRouter();
  const all = useMemo(() => startsFrom(templates), [templates]);
  const [chosenId, setChosenId] = useState(start);
  const [query, setQuery] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = all.filter((entry) =>
    words.every((word) =>
      `${entry.name} ${entry.detail}`.toLowerCase().includes(word),
    ),
  );
  const chosen = all.find((entry) => entry.id === chosenId) ?? all[0];

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!chosen) return;
    if (!name.trim()) {
      setProblem("Give it a name");
      return;
    }
    setBusy(true);
    try {
      const { id } = await getJson<{ id: string }>(
        chosen.saved ? `/api/projects/${chosen.id}/duplicate` : "/api/projects",
        {
          method: "POST",
          json: chosen.saved
            ? { name: name.trim() }
            : { name: name.trim(), template: chosen.id },
        },
      );
      router.push(`/doc/${id}`);
    } catch (error) {
      setProblem(messageOf(error));
      setBusy(false);
    }
  };

  const group = (title: string, entries: Start[]) =>
    entries.length > 0 && (
      <fieldset key={title}>
        <legend>{title}</legend>
        {entries.map((entry) => (
          <label key={entry.id}>
            <input
              type="radio"
              name="start"
              className="sr"
              checked={entry.id === chosen?.id}
              onChange={() => setChosenId(entry.id)}
            />
            <span className="swatch" style={{ background: entry.cloth }} />
            <span>
              {entry.name}
              <small>{entry.detail}</small>
            </span>
          </label>
        ))}
      </fieldset>
    );

  return (
    <form className="new-project" onSubmit={create}>
      <div className="starts-list">
        <label className="search">
          <SearchIcon />
          <span className="sr">Search templates</span>
          <input
            type="search"
            placeholder="Search templates"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              if (found[0]) setChosenId(found[0].id);
            }}
          />
        </label>
        <div className="starts-scroll">
          {group(
            "Your templates",
            found.filter((entry) => entry.saved),
          )}
          {group(
            "Formats",
            found.filter((entry) => !entry.saved),
          )}
          {!found.length && <p className="note">No template by that name</p>}
        </div>
      </div>
      <div className="start-chosen">
        <div className="named">
          <label htmlFor="project-name">Project name</label>
          <input
            id="project-name"
            className="field"
            maxLength={100}
            autoComplete="off"
            // biome-ignore lint/a11y/noAutofocus: the one thing left to fill in
            autoFocus
            value={name}
            aria-invalid={problem !== ""}
            aria-describedby="project-problem"
            onChange={(event) => {
              setName(event.target.value);
              setProblem("");
            }}
          />
          <p id="project-problem" className="problem" role="alert">
            {problem}
          </p>
        </div>
        <div className="start-preview">
          {!chosen ? null : !chosen.saved ? (
            <Image
              src={`/pages/${chosen.id}.jpg`}
              alt={`First page in ${chosen.name}`}
              width={1445}
              height={1870}
              sizes="340px"
              loading="eager"
            />
          ) : chosen.saved.build ? (
            <PdfThumb
              key={chosen.saved.build.id}
              url={`/api/projects/${chosen.id}/pdf?build=${chosen.saved.build.id}`}
            />
          ) : (
            <p className="note">Typeset this template once to see it here.</p>
          )}
        </div>
        <button type="submit" className="button" disabled={busy}>
          {busy ? "Creating…" : `Create from ${chosen?.name ?? "template"}`}
        </button>
      </div>
    </form>
  );
}
