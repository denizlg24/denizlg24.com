"use client";

import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  codeFolding,
  foldKeymap,
  indentOnInput,
} from "@codemirror/language";
import { type Diagnostic, linter, lintKeymap } from "@codemirror/lint";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import {
  Compartment,
  EditorSelection,
  EditorState,
  StateEffect,
  StateField,
} from "@codemirror/state";
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { latexSupport } from "@repo/latex-editor/latex-language";
import {
  type Ref,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
} from "react";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import type { EditorContext } from "@/lib/ai/assistant";
import type { Diagnostic as BuildProblem } from "@/lib/compile/types";
import { ACCEPTED } from "@/lib/project/decide";
import { proposals, type TextFile } from "@/lib/project/doc";
import { extension } from "@/lib/project/paths";
import { offerInsideBraces, projectCompletions } from "./completions";
import { type GhostSource, ghostText } from "./ghost";
import { type ProposalActions, proposalMarks } from "./proposal-marks";
import { pageTheme } from "./theme";

const setProblems = StateEffect.define<{ line: number; message: string }[]>();

/** Errors from the last build, which move with the lines they are about. */
const problems = StateField.define<Diagnostic[]>({
  create: () => [],
  update(held, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(setProblems))
        return effect.value.flatMap(({ line, message }) => {
          if (line < 1 || line > transaction.state.doc.lines) return [];
          const { from, to, text } = transaction.state.doc.line(line);
          const indent = text.length - text.trimStart().length;
          return [{ from: from + indent, to, severity: "error", message }];
        });
    return transaction.docChanged
      ? held.map((entry) => ({
          ...entry,
          from: transaction.changes.mapPos(entry.from, 1),
          to: Math.max(
            transaction.changes.mapPos(entry.from, 1),
            transaction.changes.mapPos(entry.to, -1),
          ),
        }))
      : held;
  },
});

export interface SourceHandle {
  reveal: (line: number, focus?: boolean) => void;
  /** False when the cursor is in the preamble, where text would break it. */
  insert: (text: string) => boolean;
  context: () => EditorContext;
  line: () => number;
}

interface Kept {
  undo: Y.UndoManager;
  anchor: number;
  scroll: StateEffect<unknown> | null;
}

export interface SourceProps {
  ref: Ref<SourceHandle>;
  file: TextFile;
  isMain: boolean;
  isMulti: boolean;
  awareness: Awareness;
  readOnly: boolean;
  problems: BuildProblem[];
  actions: Omit<ProposalActions, "canWrite">;
  kept: Map<string, Kept>;
  /** Where to land, when the file was opened to show something. */
  landing: number | null;
  onTyped: () => void;
  onContinue: GhostSource["ask"];
  /** Whether a pause in typing asks for the next words by itself. */
  completes: boolean;
}
export type KeptFiles = SourceProps["kept"];

export function Source({
  ref,
  file,
  isMain,
  isMulti,
  awareness,
  readOnly,
  problems: found,
  actions,
  kept,
  landing,
  onTyped,
  onContinue,
  completes,
}: SourceProps) {
  const holder = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const locked = useRef(new Compartment());
  const language = useRef(new Compartment());
  const typed = useEffectEvent(onTyped);
  const next = useEffectEvent(onContinue);
  const automatic = useEffectEvent(() => completes);
  const accept = useEffectEvent(actions.accept);
  const reject = useEffectEvent(actions.reject);
  const { id, path, text } = file;

  const grammar = () => {
    const kind = extension(path);
    return kind === "bib" || kind === "csv" || kind === "txt" || kind === "md"
      ? []
      : latexSupport({
          fileName: path,
          isMainFile: isMain,
          isMultiFile: isMulti,
          ownsCompletion: false,
        });
  };
  const starting = useEffectEvent(() => ({
    grammar: grammar(),
    readOnly,
    landing,
  }));

  useEffect(() => {
    const { doc } = text;
    if (!holder.current || !doc) return;
    const start = starting();
    let memory = kept.get(id);
    if (!memory) {
      memory = {
        undo: new Y.UndoManager(text, {
          captureTimeout: 600,
          trackedOrigins: new Set([ACCEPTED]),
        }),
        anchor: 0,
        scroll: null,
      };
      kept.set(id, memory);
    }
    const memo = memory;
    const content = text.toString();
    const marks = proposalMarks(doc, id, {
      canWrite: !start.readOnly,
      accept: (proposal) => accept(proposal),
      reject: (proposal) => reject(proposal),
    });
    const anchor = Math.min(memo.anchor, content.length);
    // Results are matched to their source by identity, so there is only one.
    const fromProject = [{ autocomplete: projectCompletions(doc) }];
    const own = new EditorView({
      parent: holder.current,
      scrollTo: start.landing === null && memo.scroll ? memo.scroll : undefined,
      state: EditorState.create({
        doc: content,
        selection: { anchor },
        extensions: [
          ghostText({
            ask: (...asked) => next(...asked),
            automatic: () => automatic(),
          }),
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          drawSelection(),
          dropCursor(),
          EditorState.allowMultipleSelections.of(true),
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          codeFolding(),
          autocompletion(),
          offerInsideBraces,
          highlightActiveLine(),
          highlightSelectionMatches(),
          EditorView.lineWrapping,
          EditorState.languageData.of(() => fromProject),
          keymap.of([
            ...closeBracketsKeymap,
            ...yUndoManagerKeymap,
            ...searchKeymap,
            ...foldKeymap,
            ...completionKeymap,
            ...lintKeymap,
            ...defaultKeymap,
            indentWithTab,
          ]),
          problems,
          linter((current) => current.state.field(problems), {
            delay: 100,
            needsRefresh: (update) =>
              update.startState.field(problems) !==
              update.state.field(problems),
          }),
          marks.extension,
          language.current.of(start.grammar),
          locked.current.of(EditorState.readOnly.of(start.readOnly)),
          pageTheme,
          EditorView.contentAttributes.of({
            "aria-label": path,
            autocorrect: "off",
            autocapitalize: "off",
          }),
          yCollab(text, awareness, { undoManager: memo.undo }),
          EditorView.updateListener.of((update) => {
            if (
              update.docChanged &&
              update.transactions.some(
                (entry) =>
                  entry.isUserEvent("input") ||
                  entry.isUserEvent("delete") ||
                  entry.isUserEvent("move"),
              )
            )
              typed();
            if (update.selectionSet || update.docChanged) {
              memo.anchor = update.state.selection.main.head;
              awareness.setLocalStateField(
                "line",
                update.state.doc.lineAt(memo.anchor).number,
              );
            }
          }),
        ],
      }),
    });
    view.current = own;
    awareness.setLocalStateField("file", id);
    const redraw = () => marks.refresh(own);
    proposals(doc).observe(redraw);
    // An edit whose passage changed under it comes down, or back up.
    const changed = (event: Y.YTextEvent) => {
      if (listOpen(doc, id)) queueMicrotask(redraw);
      return event;
    };
    text.observe(changed);
    if (start.landing !== null) {
      const line = own.state.doc.line(
        Math.max(1, Math.min(start.landing, own.state.doc.lines)),
      );
      own.dispatch({
        selection: { anchor: line.from },
        effects: EditorView.scrollIntoView(line.from, { y: "center" }),
      });
    }
    return () => {
      proposals(doc).unobserve(redraw);
      text.unobserve(changed);
      memo.scroll = own.scrollSnapshot();
      view.current = null;
      own.destroy();
    };
  }, [id, text, awareness, kept, path]);

  useEffect(() => {
    view.current?.dispatch({
      effects: language.current.reconfigure(grammar()),
    });
  }, [path, isMain, isMulti]);

  useEffect(() => {
    view.current?.dispatch({
      effects: locked.current.reconfigure(EditorState.readOnly.of(readOnly)),
    });
  }, [readOnly]);

  useEffect(() => {
    view.current?.dispatch({
      effects: setProblems.of(
        found.flatMap((entry) =>
          entry.line ? [{ line: entry.line, message: entry.message }] : [],
        ),
      ),
    });
  }, [found, id]);

  useImperativeHandle(ref, () => ({
    reveal(line, focus = true) {
      const own = view.current;
      if (!own) return;
      const at = own.state.doc.line(
        Math.max(1, Math.min(line, own.state.doc.lines)),
      );
      own.dispatch({
        ...(focus && { selection: { anchor: at.from } }),
        effects: EditorView.scrollIntoView(at.from, { y: "center" }),
      });
      if (focus) own.focus();
    },
    insert(words) {
      const own = view.current;
      if (!own || own.state.readOnly) return false;
      const body = own.state.doc.toString().indexOf("\\begin{document}");
      if (own.state.selection.main.from <= body) return false;
      own.dispatch(
        own.state.changeByRange((range) => ({
          changes: { from: range.from, to: range.to, insert: words },
          range: EditorSelection.cursor(range.from + words.length),
        })),
        { userEvent: "input.insert", scrollIntoView: true },
      );
      own.focus();
      return true;
    },
    context() {
      const own = view.current;
      if (!own) return { file: path, line: null, selection: null };
      const { main } = own.state.selection;
      return {
        file: path,
        line: own.state.doc.lineAt(main.head).number,
        selection: main.empty
          ? null
          : own.state.sliceDoc(main.from, Math.min(main.to, main.from + 8_000)),
      };
    },
    line: () => {
      const own = view.current;
      return own
        ? own.state.doc.lineAt(own.state.selection.main.head).number
        : 1;
    },
  }));

  return <div className="source" ref={holder} />;
}

function listOpen(doc: Y.Doc, file: string): boolean {
  for (const proposal of proposals(doc).values())
    if (proposal.state === "open" && proposal.file === file) return true;
  return false;
}
