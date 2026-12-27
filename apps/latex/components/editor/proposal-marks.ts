import {
  type EditorState,
  type Extension,
  StateEffect,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  WidgetType,
} from "@codemirror/view";
import type * as Y from "yjs";

import { placeProposal } from "@/lib/project/anchor";
import { type ListedProposal, listProposals } from "@/lib/project/view";

export interface ProposalActions {
  canWrite: boolean;
  accept: (id: string) => Promise<void>;
  reject: (id: string) => void;
}

/** The words an edit puts in, under the ones it takes out. */
class Offer extends WidgetType {
  constructor(
    readonly proposal: ListedProposal,
    readonly actions: ProposalActions,
  ) {
    super();
  }

  override eq(other: Offer): boolean {
    return (
      other.proposal.id === this.proposal.id &&
      other.actions.canWrite === this.actions.canWrite
    );
  }

  override toDOM(): HTMLElement {
    const { id, after, why } = this.proposal;
    const box = document.createElement("div");
    box.className = "offer-box";
    const text = document.createElement("pre");
    text.textContent = after || "Removed";
    if (!after) text.className = "removed";
    const foot = document.createElement("div");
    const reason = document.createElement("span");
    reason.textContent = why;
    foot.append(reason);
    if (this.actions.canWrite) {
      const reject = document.createElement("button");
      reject.type = "button";
      reject.textContent = "Reject";
      reject.onclick = () => this.actions.reject(id);
      const accept = document.createElement("button");
      accept.type = "button";
      accept.className = "accept";
      accept.textContent = "Accept";
      accept.onclick = async () => {
        accept.disabled = true;
        await this.actions.accept(id);
        accept.disabled = false;
      };
      foot.append(reject, accept);
    }
    box.append(text, foot);
    return box;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

const refresh = StateEffect.define<null>();

export function proposalMarks(
  doc: Y.Doc,
  file: string,
  actions: ProposalActions,
): { extension: Extension; refresh: (view: EditorView) => void } {
  const draw = (state: EditorState): DecorationSet => {
    const marks = listProposals(doc).flatMap((proposal) => {
      if (proposal.state !== "open" || proposal.file !== file) return [];
      const place = placeProposal(doc, proposal);
      if (place.kind !== "ready" || place.span.to > state.doc.length) return [];
      const { from, to } = place.span;
      const widget = Decoration.widget({
        widget: new Offer(proposal, actions),
        block: true,
        side: 1,
      }).range(state.doc.lineAt(to).to);
      return from < to
        ? [Decoration.mark({ class: "offer-old" }).range(from, to), widget]
        : [widget];
    });
    return Decoration.set(marks, true);
  };
  const field = StateField.define<DecorationSet>({
    create: draw,
    update(marks, transaction) {
      // Between refreshes the marks travel with the text: the shared document
      // can be a transaction ahead of this one.
      return transaction.effects.some((effect) => effect.is(refresh))
        ? draw(transaction.state)
        : marks.map(transaction.changes);
    },
    provide: (self) => EditorView.decorations.from(self),
  });
  return {
    extension: field,
    refresh: (view) => view.dispatch({ effects: refresh.of(null) }),
  };
}
