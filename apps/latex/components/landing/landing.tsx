"use client";

import dynamic from "next/dynamic";
import Image from "next/image";
import { type CSSProperties, type FormEvent, useState } from "react";

import { Cover, clothVars } from "@/components/book";
import { BOOKS, bookFor, type TemplateId } from "@/lib/templates";

const Desks = dynamic(() => import("./desks"), {
  ssr: false,
  loading: () => <div style={{ minHeight: 308 }} />,
});

const INDEX: [string, string[]][] = [
  [
    "Assistant",
    [
      "offers edits; you accept or reject",
      "suggests the next words as you write",
      "on credits, your own API key, or a model on your computer",
    ],
  ],
  ["Citations", ["searched in OpenAlex, added to your .bib"]],
  [
    "Collaborators",
    ["any number, in the same sentence", "as editors or readers, by link"],
  ],
  ["Errors", ["by file and line, in the margin"]],
  ["Figures", ["PNG, JPEG, PDF and SVG, dropped into any folder"]],
  ["Offline", ["keep typing; it merges when you are back"]],
  ["Overleaf", ["bring a source ZIP or a template link"]],
  ["Source and page", ["go from either to the other"]],
  ["Templates", ["IEEE, Springer, ACM, Elsevier and three plain ones"]],
  ["Versions", ["kept as you write, compared, restored"]],
];

const OVERLEAF =
  /^https:\/\/(?:[a-z]+\.)?overleaf\.com\/latex\/templates\/[^/]+\/[^/]+\/?$/;

export function Landing({
  signedIn,
  signInBase,
}: {
  signedIn: boolean;
  signInBase: string;
}) {
  const [chosen, setChosen] = useState<TemplateId>("ieee");
  const [link, setLink] = useState("");
  const [problem, setProblem] = useState("");
  const book = bookFor(chosen);

  const enter = (path: string) => {
    if (signedIn) return path;
    const [base, query] = signInBase.split("?");
    const params = new URLSearchParams(query);
    params.set("returnTo", path);
    return `${base}?${params}`;
  };
  const start = enter("/dashboard");

  const bring = (event: FormEvent) => {
    event.preventDefault();
    const url = link.trim();
    if (!OVERLEAF.test(url)) {
      setProblem("That is not an Overleaf template link.");
      return;
    }
    location.assign(enter(`/dashboard?import=${encodeURIComponent(url)}`));
  };

  return (
    <div className="landing">
      <header className="hero">
        <nav aria-label="Main">
          <a href="/">latex.denizlg24.com</a>
          <a href="#templates">Templates</a>
          <a href="#together">Together</a>
          <a href="#index">Index</a>
          <a className="button" href={start}>
            {signedIn ? "Your projects" : "Sign in"}
          </a>
        </nav>
        <div className="hero-say">
          <h1>Every paper starts as somebody else’s format</h1>
          <a className="button large" href={start}>
            Start writing
          </a>
        </div>
        <div className="pile">
          {BOOKS.map((entry) => {
            const place: CSSProperties & Record<`--${string}`, number> = {
              "--thick":
                entry.thick / BOOKS.reduce((sum, one) => sum + one.thick, 0),
              "--left": entry.left,
              "--wide": entry.wide,
            };
            return (
              <button
                key={entry.id}
                type="button"
                aria-label={`${entry.name} template`}
                aria-pressed={entry.id === chosen}
                className={`spine ${entry.thick < 0.03 ? "slim" : ""}`}
                style={{ ...clothVars(entry.id), ...place }}
                onClick={() => {
                  setChosen(entry.id);
                  document.getElementById("templates")?.scrollIntoView();
                }}
              >
                <span className="spine-title">{entry.name}</span>
                <em>{entry.cls}.cls</em>
              </button>
            );
          })}
        </div>
      </header>

      <main>
        <section
          id="templates"
          className="spread"
          style={clothVars(book.id)}
          aria-label="Templates"
        >
          <div className="spread-open">
            <Cover book={book} key={book.id} />
            <Image
              className="spread-page"
              src={`/pages/${book.id}.jpg`}
              alt={`First page of a paper in the ${book.name} template`}
              width={1445}
              height={1870}
              sizes="(max-width: 860px) 46vw, 34vw"
            />
            <div className="spread-tell" aria-live="polite">
              <h2>{book.name}</h2>
              <p>{book.use}</p>
              <a className="button" href={enter(`/dashboard?new=${book.id}`)}>
                Start with this one
              </a>
            </div>
          </div>
          <div className="rack">
            {BOOKS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                aria-label={entry.name}
                aria-pressed={entry.id === chosen}
                onClick={() => setChosen(entry.id)}
              >
                <Cover book={entry} />
              </button>
            ))}
          </div>
        </section>

        <section id="together" className="together">
          <Desks />
        </section>

        <section id="index" className="index">
          <h2>Index</h2>
          <dl>
            {INDEX.map(([term, meanings]) => (
              <div key={term}>
                <dt>{term}</dt>
                {meanings.map((meaning) => (
                  <dd key={meaning}>{meaning}</dd>
                ))}
              </div>
            ))}
          </dl>
        </section>

        <section className="bring">
          <h2>Bring the one you already started</h2>
          <form onSubmit={bring} noValidate>
            <label htmlFor="overleaf">Overleaf template link</label>
            <div className="row">
              <input
                id="overleaf"
                className="field"
                type="url"
                inputMode="url"
                placeholder="https://www.overleaf.com/latex/templates/…"
                value={link}
                aria-invalid={problem !== ""}
                aria-describedby="overleaf-problem"
                onChange={(event) => {
                  setLink(event.target.value);
                  setProblem("");
                }}
              />
              <button type="submit" className="button large">
                Import
              </button>
            </div>
            <output id="overleaf-problem" htmlFor="overleaf">
              {problem || (
                <a href={enter("/dashboard?import=")}>Or upload a source ZIP</a>
              )}
            </output>
          </form>
        </section>
      </main>
      <footer>
        <a href="https://denizlg24.com">denizlg24.com</a>
        <a href="/privacy">Privacy</a>
        <a href="/terms">Terms</a>
      </footer>
    </div>
  );
}
