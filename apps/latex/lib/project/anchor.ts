import { fromBase64, toBase64 } from "lib0/buffer";
import * as Y from "yjs";

import { files, type Proposal, proposals } from "./doc";

const pack = (position: Y.RelativePosition) =>
  toBase64(Y.encodeRelativePosition(position));

export interface Span {
  from: number;
  to: number;
}

export function anchorSpan(text: Y.Text, span: Span) {
  if (span.from === span.to) {
    // One point, one anchor: two leaning apart would cross when somebody types
    // between them.
    const point = pack(
      Y.createRelativePositionFromTypeIndex(text, span.from, -1),
    );
    return { from: point, to: point };
  }
  return {
    from: pack(Y.createRelativePositionFromTypeIndex(text, span.from, 0)),
    // Leans left, so words typed right after the passage stay outside it.
    to: pack(Y.createRelativePositionFromTypeIndex(text, span.to, -1)),
  };
}

function resolve(doc: Y.Doc, packed: string, text: Y.Text): number | null {
  try {
    const found = Y.createAbsolutePositionFromRelativePosition(
      Y.decodeRelativePosition(fromBase64(packed)),
      doc,
    );
    return found?.type === text ? found.index : null;
  } catch {
    return null;
  }
}

export type Placement =
  | { kind: "ready"; text: Y.Text; span: Span }
  /** Someone changed the passage after the edit was written. */
  | { kind: "moved-on"; text: Y.Text; span: Span }
  | { kind: "gone" };

export function placeProposal(doc: Y.Doc, proposal: Proposal): Placement {
  const entry = files(doc).get(proposal.file);
  const text = entry?.get("text");
  if (!(text instanceof Y.Text) || entry?.get("trashed") === true)
    return { kind: "gone" };
  const from = resolve(doc, proposal.from, text);
  const to = resolve(doc, proposal.to, text);
  if (from === null || to === null || to < from) return { kind: "gone" };
  const span = { from, to };
  return text.toString().slice(from, to) === proposal.before
    ? { kind: "ready", text, span }
    : { kind: "moved-on", text, span };
}

/**
 * Applies an edit, or reports why it cannot be. The caller must hold the
 * server's claim on it first: two replicas applying the same edit would delete
 * the old words once and insert the new ones twice.
 */
export function applyProposal(
  doc: Y.Doc,
  id: string,
  person: string,
  origin: unknown,
): Placement["kind"] | "decided" {
  const proposal = proposals(doc).get(id);
  if (proposal?.state !== "open") return "decided";
  const placement = placeProposal(doc, proposal);
  if (placement.kind !== "ready") return placement.kind;
  doc.transact(() => {
    const { text, span } = placement;
    // Insert first: with nothing left between them, a collaborator's cursor
    // inside the old passage would have no neighbour to land on.
    text.insert(span.to, proposal.after);
    text.delete(span.from, span.to - span.from);
    proposals(doc).set(id, {
      ...proposal,
      state: "accepted",
      decidedBy: person,
    });
  }, origin);
  return "ready";
}

export function rejectProposal(doc: Y.Doc, id: string, person: string): void {
  const proposal = proposals(doc).get(id);
  if (proposal?.state !== "open") return;
  proposals(doc).set(id, { ...proposal, state: "rejected", decidedBy: person });
}
