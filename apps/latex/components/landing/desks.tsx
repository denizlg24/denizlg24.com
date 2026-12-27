"use client";

import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { latexSupport } from "@repo/latex-editor/latex-language";
import { useEffect, useRef, useState } from "react";
import { yCollab } from "y-codemirror.next";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import * as Y from "yjs";

import { pageTheme } from "@/components/editor/theme";

const START = String.raw`\section{Introduction}
Three heptagons meet at every corner,
which leaves no room on flat paper.
`;

interface Writer {
  name: string;
  colour: string;
  /** What they add on their own, until the visitor types. */
  adds: { after: string; words: string }[];
}
const WRITERS: [Writer, Writer] = [
  {
    name: "Ada",
    colour: "#2743d6",
    adds: [
      { after: "Three ", words: "regular " },
      { after: "flat paper", words: ", so we bend it" },
    ],
  },
  {
    name: "Emmy",
    colour: "#a8330c",
    adds: [
      { after: "every corner", words: " of the tiling" },
      { after: "we bend it", words: " into a disc" },
    ],
  },
];

/** The same replicas the editor uses, with a cable in place of the server. */
class Wire {
  readonly desks = WRITERS.map((writer) => {
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    awareness.setLocalStateField("user", {
      name: writer.name,
      color: writer.colour,
      colorLight: `${writer.colour}30`,
    });
    return { doc, awareness };
  });
  private connected = true;

  constructor() {
    const [a, b] = this.desks;
    if (!a || !b) return;
    a.doc.getText("t").insert(0, START);
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc), this);
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      from.doc.on("update", (update: Uint8Array, origin: unknown) => {
        if (this.connected && origin !== this)
          Y.applyUpdate(to.doc, update, this);
      });
      from.awareness.on("update", (_: unknown, origin: unknown) => {
        if (this.connected && origin !== this) this.showCursor(from, to);
      });
    }
  }

  private showCursor(
    from: Wire["desks"][number],
    to: Wire["desks"][number],
  ): void {
    applyAwarenessUpdate(
      to.awareness,
      encodeAwarenessUpdate(from.awareness, [from.doc.clientID]),
      this,
    );
  }

  connect(on: boolean): void {
    const [a, b] = this.desks;
    if (!a || !b || on === this.connected) return;
    this.connected = on;
    if (!on) {
      removeAwarenessStates(a.awareness, [b.doc.clientID], this);
      removeAwarenessStates(b.awareness, [a.doc.clientID], this);
      return;
    }
    const [forA, forB] = [
      Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(a.doc)),
      Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc)),
    ];
    Y.applyUpdate(a.doc, forA, this);
    Y.applyUpdate(b.doc, forB, this);
    for (const desk of [a, b])
      desk.awareness.setLocalState(desk.awareness.getLocalState());
  }

  destroy(): void {
    for (const { doc, awareness } of this.desks) {
      awareness.destroy();
      doc.destroy();
    }
  }
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function perform(
  views: EditorView[],
  live: () => boolean,
): Promise<void> {
  const write = async (index: number) => {
    const view = views[index];
    const writer = WRITERS[index];
    if (!view || !writer) return;
    for (const { after, words } of writer.adds) {
      await pause(500 + index * 350);
      let at = -1;
      while (at < 0) {
        if (!live()) return;
        const found = view.state.doc.toString().indexOf(after);
        at = found < 0 ? -1 : found + after.length;
        if (at < 0) await pause(200);
      }
      view.dispatch({ selection: { anchor: at } });
      for (const letter of words) {
        if (!live()) return;
        const { head } = view.state.selection.main;
        view.dispatch({
          changes: { from: head, insert: letter },
          selection: { anchor: head + 1 },
        });
        await pause(70 + Math.random() * 70);
      }
    }
  };
  await Promise.all([write(0), write(1)]);
}

export default function Desks() {
  const [connected, setConnected] = useState(true);
  const [apart, setApart] = useState(false);
  const wire = useRef<Wire | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const holders = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    const own = new Wire();
    wire.current = own;
    let touched = false;
    let alive = true;
    const touch = () => {
      touched = true;
    };
    const views = own.desks.flatMap(({ doc, awareness }, index) => {
      const parent = holders.current[index];
      if (!parent) return [];
      const text = doc.getText("t");
      return new EditorView({
        parent,
        state: EditorState.create({
          doc: text.toString(),
          extensions: [
            latexSupport({
              fileName: "intro.tex",
              isMainFile: false,
              isMultiFile: true,
            }).language,
            EditorView.lineWrapping,
            pageTheme,
            yCollab(text, awareness),
            EditorView.contentAttributes.of({
              "aria-label": `${WRITERS[index]?.name}’s copy`,
              spellcheck: "false",
            }),
            EditorView.domEventHandlers({ keydown: touch, pointerdown: touch }),
          ],
        }),
      });
    });
    const compare = () => {
      const [a, b] = own.desks;
      setApart(
        a?.doc.getText("t").toString() !== b?.doc.getText("t").toString(),
      );
    };
    for (const { doc } of own.desks) doc.on("update", compare);

    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const seen = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        seen.disconnect();
        void perform(views, () => alive && !touched);
      },
      { threshold: 0.6 },
    );
    if (root.current && !still) seen.observe(root.current);
    return () => {
      alive = false;
      seen.disconnect();
      for (const view of views) view.destroy();
      own.destroy();
    };
  }, []);

  const toggle = () => {
    wire.current?.connect(!connected);
    setConnected(!connected);
  };

  return (
    <>
      <div className="together-head">
        <h2>Two people, one sentence</h2>
        <p className="cable-say" aria-live="polite">
          {connected
            ? "Type in both. Pull the cable."
            : apart
              ? "Apart. Plug it back in."
              : "Unplugged. Keep typing."}
        </p>
      </div>
      <div className="desks" ref={root}>
        {WRITERS.map((writer, index) => (
          <div
            key={writer.name}
            className="desk"
            style={
              {
                "--who": writer.colour,
                "--who-ink": "#fff",
                order: index * 2,
              } as React.CSSProperties
            }
          >
            <div className="desk-name">{writer.name}</div>
            <div
              ref={(element) => {
                holders.current[index] = element;
              }}
            />
          </div>
        ))}
        <button
          type="button"
          className="cable"
          style={{ order: 1 }}
          aria-pressed={connected}
          aria-label={connected ? "Pull the cable" : "Plug the cable in"}
          onClick={toggle}
        >
          <svg viewBox="0 0 160 60" aria-hidden="true">
            <g className="plug left">
              <path d="M-4 30H52" />
              <path d="M52 17h16v26H52z" style={{ fill: "var(--brass)" }} />
              <path d="M70 24h10M70 36h10" />
            </g>
            <g className="plug right">
              <path d="M164 30H106" />
              <path d="M84 15h22v30H84z" style={{ fill: "var(--brass)" }} />
            </g>
          </svg>
        </button>
      </div>
    </>
  );
}
