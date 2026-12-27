"use client";

import { unifiedMergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type * as Y from "yjs";

import { useConfirm } from "@/components/dialog";
import { toast } from "@/components/toast";
import { call, getJson, messageOf } from "@/lib/api";
import {
  type Manifest,
  type ManifestFile,
  restoreManifest,
  toManifest,
} from "@/lib/project/doc";
import type { SyncClient } from "@/lib/sync/client";
import { ago } from "@/lib/time";
import { pageTheme } from "./theme";

interface Version {
  id: string;
  label: string | null;
  at: string;
  authors: string[];
}
interface Change {
  id: string;
  path: string;
  was: ManifestFile | null;
  now: ManifestFile | null;
}

const nameOf = ({ label, at }: Version) =>
  label ??
  new Date(at).toLocaleString("en", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

const same = (a: ManifestFile, b: ManifestFile) =>
  a.path === b.path && a.text === b.text && a.asset?.sha === b.asset?.sha;

/** What is different now, compared with a version. */
function compare(was: Manifest, now: Manifest): Change[] {
  const before = new Map(was.files.map((file) => [file.id, file]));
  const after = new Map(now.files.map((file) => [file.id, file]));
  return [...new Set([...before.keys(), ...after.keys()])]
    .flatMap((id) => {
      const [old, current] = [before.get(id) ?? null, after.get(id) ?? null];
      if (old && current && same(old, current)) return [];
      return [
        { id, path: current?.path ?? old?.path ?? "", was: old, now: current },
      ];
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

export function History({
  doc,
  client,
  project,
  canWrite,
  onClose,
}: {
  doc: Y.Doc;
  client: SyncClient;
  project: string;
  canWrite: boolean;
  onClose: () => void;
}) {
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [chosen, setChosen] = useState<Version | null>(null);
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [problem, setProblem] = useState("");
  const [label, setLabel] = useState("");
  const { confirm, element } = useConfirm();

  const load = useCallback(async () => {
    try {
      const found = await getJson<{ versions: Version[] }>(
        `/api/projects/${project}/versions`,
      );
      setVersions(found.versions);
      setChosen((now) => now ?? found.versions[0] ?? null);
    } catch (error) {
      setProblem(messageOf(error));
    }
  }, [project]);
  useEffect(() => {
    void load();
    return client.onNotice((notice) => {
      if (notice.type === "version") void load();
    });
  }, [load, client]);

  useEffect(() => {
    if (!chosen) return;
    const controller = new AbortController();
    setManifest(null);
    getJson<Manifest>(`/api/projects/${project}/versions/${chosen.id}`, {
      signal: controller.signal,
    }).then(setManifest, (error: unknown) => {
      if (!controller.signal.aborted) setProblem(messageOf(error));
    });
    return () => controller.abort();
  }, [chosen, project]);

  const changes = useMemo(
    () => (manifest ? compare(manifest, toManifest(doc)) : null),
    [manifest, doc],
  );

  const name = async () => {
    try {
      await client.saved();
      await call(`/api/projects/${project}/versions`, {
        method: "POST",
        json: { label: label.trim() },
      });
      setLabel("");
      await load();
    } catch (error) {
      setProblem(messageOf(error));
    }
  };

  return (
    <div className="history">
      <aside>
        <div className="history-head">
          <h2>History</h2>
          <button type="button" className="quiet-button" onClick={onClose}>
            Back to writing
          </button>
        </div>
        {canWrite && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void name();
            }}
          >
            <input
              className="field"
              aria-label="Name for the project as it is now"
              placeholder="Name it as it is now"
              maxLength={80}
              value={label}
              onChange={(event) => setLabel(event.target.value)}
            />
            <button type="submit" className="button" disabled={!label.trim()}>
              Save
            </button>
          </form>
        )}
        <ol>
          {versions?.map((version) => (
            <li key={version.id}>
              <button
                type="button"
                aria-pressed={version.id === chosen?.id}
                onClick={() => setChosen(version)}
              >
                <span>{nameOf(version)}</span>
                <small>
                  {ago(version.at)}
                  {version.authors.length > 0 &&
                    `, ${version.authors.join(", ")}`}
                </small>
              </button>
            </li>
          ))}
        </ol>
      </aside>
      <section aria-label="Changes">
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        {chosen && (
          <div className="history-head">
            <h2>Changed since {nameOf(chosen)}</h2>
            {canWrite && changes && changes.length > 0 && (
              <button
                type="button"
                className="button"
                onClick={() =>
                  confirm({
                    title: "Restore this version?",
                    body: "Everyone in the project goes back to it. The project as it is now stays in History.",
                    action: "Restore",
                    run: async () => {
                      if (!manifest) return;
                      try {
                        await client.saved();
                        await call(`/api/projects/${project}/versions`, {
                          method: "POST",
                          json: { label: "Before restoring" },
                        });
                        restoreManifest(doc, manifest, "restore");
                        toast("Restored");
                        onClose();
                      } catch (error) {
                        setProblem(messageOf(error));
                      }
                    },
                  })
                }
              >
                Restore this version
              </button>
            )}
          </div>
        )}
        {changes && !changes.length && (
          <p className="note">Nothing has changed since.</p>
        )}
        {changes?.map((change) => (
          <article key={change.id}>
            <h3>
              {change.was && change.now && change.was.path !== change.now.path
                ? `${change.was.path} → ${change.now.path}`
                : change.path}
              <small>
                {!change.was ? "Added" : !change.now ? "Deleted" : ""}
              </small>
            </h3>
            {change.was?.text !== undefined ||
            change.now?.text !== undefined ? (
              <Diff was={change.was?.text ?? ""} now={change.now?.text ?? ""} />
            ) : (
              <p className="note">A figure or other file.</p>
            )}
          </article>
        ))}
      </section>
      {element}
    </div>
  );
}

function Diff({ was, now }: { was: string; now: string }) {
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!holder.current) return;
    const view = new EditorView({
      parent: holder.current,
      state: EditorState.create({
        doc: now,
        extensions: [
          lineNumbers(),
          EditorView.lineWrapping,
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          pageTheme,
          unifiedMergeView({
            original: was,
            mergeControls: false,
            gutter: false,
            collapseUnchanged: { margin: 2, minSize: 4 },
          }),
        ],
      }),
    });
    return () => view.destroy();
  }, [was, now]);
  return <div className="diff" ref={holder} />;
}
