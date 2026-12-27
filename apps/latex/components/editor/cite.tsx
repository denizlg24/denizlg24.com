"use client";

import { type FormEvent, useRef, useState } from "react";
import type * as Y from "yjs";

import { toast } from "@/components/toast";
import { getJson, messageOf } from "@/lib/api";
import { addText, listFiles } from "@/lib/project/doc";
import { extension } from "@/lib/project/paths";
import type { Reference } from "@/lib/references";

const doiOf = (bibtex: string) =>
  /\bdoi\s*=\s*\{([^}]+)\}/i.exec(bibtex)?.[1]?.toLowerCase();

/** Adds the entry unless its paper is there, and says which key cites it. */
function keep(doc: Y.Doc, reference: Reference): string {
  const bibs = listFiles(doc).flatMap((file) =>
    file.kind === "text" && extension(file.path) === "bib" ? [file] : [],
  );
  const doi = doiOf(reference.bibtex);
  const keys = new Set<string>();
  for (const { text } of bibs)
    for (const entry of text.toString().split(/\n(?=@)/)) {
      const key = /^\s*@\w+\s*\{\s*([^\s,]+)/.exec(entry)?.[1];
      if (!key) continue;
      if (doi && doiOf(entry) === doi) return key;
      keys.add(key.toLowerCase());
    }
  let key = reference.key;
  for (let code = 98; keys.has(key.toLowerCase()); code += 1)
    key = `${reference.key}${String.fromCharCode(code)}`;
  const entry = reference.bibtex.replace(reference.key, () => key);
  const [bib] = bibs;
  if (!bib) addText(doc, "references.bib", `${entry}\n`);
  else {
    const now = bib.text.toString();
    const gap = !now ? "" : now.endsWith("\n") ? "\n" : "\n\n";
    bib.text.insert(now.length, `${gap}${entry}\n`);
  }
  return key;
}

export function Cite({
  doc,
  canWrite,
  onCite,
}: {
  doc: Y.Doc;
  canWrite: boolean;
  onCite: (key: string) => boolean;
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Reference[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const latest = useRef<AbortController | null>(null);

  const search = async (event: FormEvent) => {
    event.preventDefault();
    latest.current?.abort();
    const controller = new AbortController();
    latest.current = controller;
    setBusy(true);
    setProblem("");
    try {
      const { references } = await getJson<{ references: Reference[] }>(
        `/api/references?q=${encodeURIComponent(query.trim())}`,
        { signal: controller.signal },
      );
      setFound(references);
    } catch (error) {
      if (controller.signal.aborted) return;
      setProblem(messageOf(error));
    }
    setBusy(false);
  };

  return (
    <div className="cite">
      <form onSubmit={search}>
        <input
          type="search"
          className="field"
          aria-label="Search papers"
          placeholder="Title, author, topic or DOI"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button
          type="submit"
          className="button"
          disabled={busy || query.trim().length < 3}
        >
          {busy ? "Searching…" : "Search"}
        </button>
      </form>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      {found && !found.length && <p className="note">No paper matches.</p>}
      <ul>
        {found?.map((reference) => (
          <li key={reference.bibtex}>
            {reference.url ? (
              <a href={reference.url} target="_blank" rel="noreferrer">
                {reference.title}
              </a>
            ) : (
              <strong>{reference.title}</strong>
            )}
            <p>
              {reference.authors.slice(0, 3).join(", ")}
              {reference.authors.length > 3 && " and others"}
            </p>
            <p>
              {[reference.venue, reference.year].filter(Boolean).join(", ")}
            </p>
            <div className="row">
              <span className="note grow">
                {reference.citations.toLocaleString("en")} citations
              </span>
              {canWrite && (
                <button
                  type="button"
                  className="quiet-button"
                  onClick={() => {
                    const key = keep(doc, reference);
                    toast(
                      onCite(key)
                        ? `Cited as ${key}`
                        : `${key} is in the bibliography. Put the cursor in the text to cite it.`,
                    );
                  }}
                >
                  Cite
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
