import { useSyncExternalStore } from "react";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { z } from "zod";

import {
  files,
  listFiles,
  listTrash,
  mainFile,
  type ProjectFile,
  type Proposal,
  proposals,
  settings,
} from "./doc";
import { listFolders } from "./folders";

// Written by other people's browsers, so read as input.
const proposalSchema = z.object({
  file: z.string(),
  from: z.string(),
  to: z.string(),
  before: z.string(),
  after: z.string(),
  why: z.string(),
  by: z.string(),
  at: z.number(),
  state: z.enum(["open", "accepted", "rejected"]),
  decidedBy: z.string().optional(),
});

export interface ListedProposal extends Proposal {
  id: string;
}

export function listProposals(doc: Y.Doc): ListedProposal[] {
  const found: ListedProposal[] = [];
  for (const [id, value] of proposals(doc)) {
    const parsed = proposalSchema.safeParse(value);
    if (parsed.success) found.push({ id, ...parsed.data });
  }
  return found.sort((a, b) => a.at - b.at);
}

export interface ProjectSnapshot {
  files: ProjectFile[];
  folders: string[];
  trash: ProjectFile[];
  main: string | null;
  proposals: ListedProposal[];
}

function read(doc: Y.Doc): ProjectSnapshot {
  return {
    files: listFiles(doc),
    folders: listFolders(doc),
    trash: listTrash(doc),
    main: mainFile(doc)?.id ?? null,
    proposals: listProposals(doc),
  };
}

/** The project's shape. Typing inside a file does not disturb it. */
export class ProjectView {
  private snapshot: ProjectSnapshot;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly doc: Y.Doc) {
    this.snapshot = read(doc);
    files(doc).observeDeep((events) => {
      if (events.some((event) => !(event.target instanceof Y.Text)))
        this.refresh();
    });
    doc.getMap("folders").observe(this.refresh);
    settings(doc).observe(this.refresh);
    proposals(doc).observe(this.refresh);
  }

  private readonly refresh = () => {
    this.snapshot = read(this.doc);
    for (const listener of this.listeners) listener();
  };

  getSnapshot = (): ProjectSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

export const useProjectView = (view: ProjectView): ProjectSnapshot =>
  useSyncExternalStore(view.subscribe, view.getSnapshot, view.getSnapshot);

const presenceSchema = z.object({
  user: z.object({ id: z.string(), name: z.string() }),
  file: z.string().nullish(),
  line: z.number().int().nullish(),
});

export interface Peer {
  client: number;
  id: string;
  name: string;
  file: string | null;
  line: number | null;
}

/** Everyone else with the project open, one entry for each window. */
export class PeersView {
  private peers: Peer[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(private readonly awareness: Awareness) {
    awareness.on("change", () => {
      const next = this.read();
      if (JSON.stringify(next) === JSON.stringify(this.peers)) return;
      this.peers = next;
      for (const listener of this.listeners) listener();
    });
  }

  private read(): Peer[] {
    const found: Peer[] = [];
    for (const [client, state] of this.awareness.getStates()) {
      if (client === this.awareness.clientID) continue;
      const parsed = presenceSchema.safeParse(state);
      if (!parsed.success) continue;
      const { user, file, line } = parsed.data;
      found.push({ client, ...user, file: file ?? null, line: line ?? null });
    }
    return found.sort((a, b) => a.client - b.client);
  }

  getSnapshot = (): Peer[] => this.peers;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

/** One entry for each person, at the window they opened last. */
export const onePerPerson = (peers: Peer[]): Peer[] => [
  ...new Map(peers.map((peer) => [peer.id, peer])).values(),
];

export const usePeers = (view: PeersView): Peer[] =>
  useSyncExternalStore(view.subscribe, view.getSnapshot, view.getSnapshot);
