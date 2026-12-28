import { completionStatus } from "@codemirror/autocomplete";
import {
  type Extension,
  Prec,
  StateEffect,
  StateField,
  type Transaction,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";

import { worthCompleting } from "@/lib/ai/completion";

interface Ghost {
  at: number;
  text: string;
  /** Asked for but not here yet. Shown only to somebody who asked by hand. */
  waiting: false | "seen" | "unseen";
}

const setGhost = StateEffect.define<Ghost | null>();

function take(view: EditorView): boolean {
  const value = view.state.field(ghost, false);
  if (!value || value.waiting) return false;
  view.dispatch({
    changes: { from: value.at, insert: value.text },
    selection: { anchor: value.at + value.text.length },
    effects: setGhost.of(null),
    userEvent: "input.complete",
    scrollIntoView: true,
  });
  return true;
}

class GhostText extends WidgetType {
  constructor(
    readonly text: string,
    readonly waiting: boolean,
  ) {
    super();
  }
  override eq(other: GhostText): boolean {
    return other.text === this.text && other.waiting === this.waiting;
  }
  override toDOM(view: EditorView): HTMLElement {
    const span = document.createElement("span");
    span.className = this.waiting ? "ghost waiting" : "ghost";
    span.textContent = this.waiting ? "…" : this.text;
    if (!this.waiting) {
      const hint = document.createElement("kbd");
      hint.textContent = matchMedia("(pointer: coarse)").matches
        ? "Tap"
        : "Tab";
      // Before the editor moves the cursor, which would dismiss the words.
      hint.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        event.stopPropagation();
        take(view);
      });
      span.append(hint);
    }
    return span;
  }
}

/** Typing what was offered keeps the rest of it on offer. */
function typedInto(value: Ghost, transaction: Transaction): Ghost | null {
  if (value.waiting || !transaction.docChanged) return null;
  const typed: string[] = [];
  let edits = 0;
  transaction.changes.iterChanges((from, to, _start, _end, inserted) => {
    edits += 1;
    if (from === value.at && to === value.at) typed.push(inserted.toString());
  });
  const [words] = typed;
  if (edits !== 1 || words === undefined) return null;
  return value.text.startsWith(words) && value.text.length > words.length
    ? {
        at: value.at + words.length,
        text: value.text.slice(words.length),
        waiting: false,
      }
    : null;
}

const ghost = StateField.define<Ghost | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(setGhost)) return effect.value;
    if (!value) return null;
    // Their own typing dismisses it; a collaborator's only moves it.
    if (transaction.isUserEvent("input")) return typedInto(value, transaction);
    if (
      transaction.selection ||
      transaction.isUserEvent("delete") ||
      transaction.isUserEvent("undo") ||
      transaction.isUserEvent("redo")
    )
      return null;
    return transaction.docChanged
      ? { ...value, at: transaction.changes.mapPos(value.at, 1) }
      : value;
  },
  provide: (self) =>
    EditorView.decorations.from(
      self,
      (value): DecorationSet =>
        value && value.waiting !== "unseen"
          ? Decoration.set(
              Decoration.widget({
                widget: new GhostText(value.text, value.waiting !== false),
                side: 1,
              }).range(value.at),
            )
          : Decoration.none,
    ),
});

const PAUSE = 450;
const BEFORE = 4_000;
const AFTER = 1_500;

export interface GhostSource {
  /** `asked` when they pressed the shortcut, rather than only paused. */
  ask: (
    before: string,
    after: string,
    signal: AbortSignal,
    asked: boolean,
  ) => Promise<string | null>;
  /** Whether a pause in typing asks by itself. */
  automatic: () => boolean;
}

/** The next words: offered after a pause or on request, and taken with Tab. */
export function ghostText({ ask, automatic }: GhostSource): Extension {
  let asking: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    asking?.abort();
    asking = null;
  };

  const around = (view: EditorView) => {
    const at = view.state.selection.main.head;
    return {
      at,
      before: view.state.sliceDoc(Math.max(0, at - BEFORE), at),
      after: view.state.sliceDoc(at, at + AFTER),
    };
  };
  const request = async (view: EditorView, asked: boolean) => {
    stop();
    const controller = new AbortController();
    asking = controller;
    const { at, before, after } = around(view);
    view.dispatch({
      effects: setGhost.of({
        at,
        text: "",
        waiting: asked ? "seen" : "unseen",
      }),
    });
    const text = await ask(before, after, controller.signal, asked);
    if (asking !== controller) return;
    asking = null;
    const now = view.state.field(ghost, false);
    if (now?.waiting)
      view.dispatch({
        effects: setGhost.of(
          text ? { at: now.at, text, waiting: false } : null,
        ),
      });
  };
  const paused = (view: EditorView) => {
    const { state } = view;
    if (
      !automatic() ||
      !view.hasFocus ||
      view.composing ||
      state.readOnly ||
      state.selection.ranges.length > 1 ||
      !state.selection.main.empty ||
      completionStatus(state) !== null ||
      state.field(ghost, false)
    )
      return;
    const { before, after } = around(view);
    if (worthCompleting(before, after)) void request(view, false);
  };
  const updated = (update: ViewUpdate) => {
    const now = update.state.field(ghost);
    if (update.startState.field(ghost) && !now) stop();
    if (!update.docChanged && !update.selectionSet) return;
    // A collaborator's edit elsewhere is no reason to start or to give up.
    if (!update.transactions.some((entry) => entry.isUserEvent("input"))) {
      if (update.selectionSet) clearTimeout(timer);
      return;
    }
    clearTimeout(timer);
    if (!now) timer = setTimeout(() => paused(update.view), PAUSE);
  };

  return [
    ghost,
    EditorView.updateListener.of(updated),
    Prec.highest(
      keymap.of([
        {
          key: "Mod-Shift-Space",
          run: (view) => {
            if (view.state.readOnly) return false;
            void request(view, true);
            return true;
          },
        },
        { key: "Tab", run: take },
        {
          key: "Escape",
          run: (view) => {
            const value = view.state.field(ghost, false);
            if (!value || value.waiting === "unseen") return false;
            view.dispatch({ effects: setGhost.of(null) });
            return true;
          },
        },
      ]),
    ),
  ];
}
