import {
  type Completion,
  type CompletionContext,
  type CompletionResult,
  startCompletion,
} from "@codemirror/autocomplete";
import { EditorView } from "@codemirror/view";
import type * as Y from "yjs";

import { listFiles } from "@/lib/project/doc";
import { extension } from "@/lib/project/paths";

const INSIDE = /\\([A-Za-z]+)\*?(?:\[[^\]]*\]){0,2}\{(?:[^{}]*,\s*)?([^{},]*)$/;
const LOOK_BACK = 400;
const CITE = /cite/i;
const REF = /^(?:[a-zA-Z]*ref|labelcref)$/;
const INPUT = /^(?:input|include|subfile)$/;
const FILES = /^(?:includegraphics|bibliography|addbibresource)$/;

function entries(source: string): Completion[] {
  const found: Completion[] = [];
  for (const match of source.matchAll(
    /@(?!comment|string|preamble)[a-z]+\s*\{\s*([^\s,{}]+)\s*,([\s\S]*?)(?=\n@|$)/gi,
  )) {
    const [, key, body = ""] = match;
    const title = /\btitle\s*=\s*[{"]+((?:[^{}"\n]|\{[^{}]*\})*)[}"]/i.exec(
      body,
    );
    if (key)
      found.push({
        label: key,
        detail: title?.[1]?.slice(0, 70),
        type: "text",
      });
  }
  return found;
}

/** The editor waits for a letter by itself; here the brace is enough. */
export const offerInsideBraces = EditorView.updateListener.of((update) => {
  if (!update.transactions.some((one) => one.isUserEvent("input.type"))) return;
  const { head } = update.state.selection.main;
  const line = update.state.doc.lineAt(head);
  const before = line.text.slice(0, head - line.from);
  if (!/[{,]$/.test(before)) return;
  const command = INSIDE.exec(before)?.[1];
  if (!command || ![CITE, REF, INPUT, FILES].some((one) => one.test(command)))
    return;
  // An update cannot start another while it is being applied.
  queueMicrotask(() => startCompletion(update.view));
});

/** Names from every file of the project, where a command expects one. */
export const projectCompletions =
  (doc: Y.Doc) =>
  (context: CompletionContext): CompletionResult | null => {
    const line = context.state.doc.lineAt(context.pos);
    // A list of keys may run over a few lines.
    const match = INSIDE.exec(
      context.state.sliceDoc(Math.max(0, line.from - LOOK_BACK), context.pos),
    );
    if (!match) return null;
    const [, command = "", typed = ""] = match;
    const files = listFiles(doc);
    const sources = (kind: string) =>
      files.flatMap((file) =>
        file.kind === "text" && extension(file.path) === kind
          ? [file.text.toString()]
          : [],
      );
    let options: Completion[];
    if (CITE.test(command)) options = sources("bib").flatMap(entries);
    else if (REF.test(command))
      options = sources("tex").flatMap((source) =>
        [...source.matchAll(/\\label\{([^}]+)\}/g)].flatMap(([, label]) =>
          label ? [{ label, type: "text" }] : [],
        ),
      );
    else if (command === "includegraphics")
      options = files.flatMap((file) =>
        file.kind === "asset" ? [{ label: file.path, type: "text" }] : [],
      );
    else if (INPUT.test(command))
      options = files.flatMap((file) =>
        extension(file.path) === "tex"
          ? [{ label: file.path.replace(/\.tex$/i, ""), type: "text" }]
          : [],
      );
    else if (command === "bibliography" || command === "addbibresource")
      options = files.flatMap((file) =>
        extension(file.path) === "bib"
          ? [
              {
                label:
                  command === "bibliography"
                    ? file.path.replace(/\.bib$/i, "")
                    : file.path,
                type: "text",
              },
            ]
          : [],
      );
    else return null;
    return options.length
      ? {
          from: context.pos - typed.length,
          options,
          validFor: /^[^{},]*$/,
        }
      : null;
  };
