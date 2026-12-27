import {
  type Extension,
  Prec,
  StateEffect,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  WidgetType,
} from "@codemirror/view";

type Ghost = { at: number; text: string; waiting: boolean };

const setGhost = StateEffect.define<Ghost | null>();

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
  override toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = this.waiting ? "ghost waiting" : "ghost";
    span.textContent = this.waiting ? "…" : this.text;
    if (!this.waiting) {
      const hint = document.createElement("kbd");
      hint.textContent = "Tab";
      span.append(hint);
    }
    return span;
  }
}

const ghost = StateField.define<Ghost | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(setGhost)) return effect.value;
    if (!value) return null;
    // Their own typing dismisses it; a collaborator's only moves it.
    if (transaction.selection || transaction.isUserEvent("input")) return null;
    return transaction.docChanged
      ? { ...value, at: transaction.changes.mapPos(value.at, 1) }
      : value;
  },
  provide: (self) =>
    EditorView.decorations.from(
      self,
      (value): DecorationSet =>
        value
          ? Decoration.set(
              Decoration.widget({
                widget: new GhostText(value.text, value.waiting),
                side: 1,
              }).range(value.at),
            )
          : Decoration.none,
    ),
});

/** The next words, asked for with a shortcut and taken with Tab. */
export function ghostText(
  ask: (
    before: string,
    after: string,
    signal: AbortSignal,
  ) => Promise<string | null>,
): Extension {
  let asking: AbortController | null = null;
  const stop = () => {
    asking?.abort();
    asking = null;
  };
  const request = async (view: EditorView) => {
    stop();
    const controller = new AbortController();
    asking = controller;
    const at = view.state.selection.main.head;
    view.dispatch({ effects: setGhost.of({ at, text: "", waiting: true }) });
    const text = await ask(
      view.state.sliceDoc(Math.max(0, at - 4_000), at),
      view.state.sliceDoc(at, at + 1_500),
      controller.signal,
    );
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
  return [
    ghost,
    EditorView.updateListener.of((update) => {
      if (update.startState.field(ghost) && !update.state.field(ghost)) stop();
    }),
    Prec.highest(
      keymap.of([
        {
          key: "Mod-Shift-Space",
          run: (view) => {
            if (view.state.readOnly) return false;
            void request(view);
            return true;
          },
        },
        {
          key: "Tab",
          run: (view) => {
            const value = view.state.field(ghost, false);
            if (!value || value.waiting) return false;
            view.dispatch({
              changes: { from: value.at, insert: value.text },
              selection: { anchor: value.at + value.text.length },
              effects: setGhost.of(null),
              userEvent: "input.complete",
            });
            return true;
          },
        },
        {
          key: "Escape",
          run: (view) => {
            if (!view.state.field(ghost, false)) return false;
            view.dispatch({ effects: setGhost.of(null) });
            return true;
          },
        },
      ]),
    ),
  ];
}
