/**
 * Typesets every template once into a cache folder, so the packages they need
 * ship with the image and a new project's first build takes seconds. Fails when
 * a template does not typeset, which is also what stops one from shipping.
 *
 *   bun scripts/warm-cache.ts <cache folder> [tectonic]
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createLatexProjectFromTemplate } from "@repo/latex-editor/templates";

import { BOOKS } from "../lib/templates";

const cache = resolve(process.argv[2] ?? "");
async function installed(): Promise<string | undefined> {
  const { createCompiler } = await import("node-latex-compiler");
  const compiler: ReturnType<typeof createCompiler> & {
    tectonicPath?: string;
  } = createCompiler({});
  return compiler.tectonicPath;
}
const engine = process.argv[3] ?? (await installed());
if (!process.argv[2] || !engine) {
  console.error("usage: warm-cache.ts <cache folder> [tectonic]");
  process.exit(2);
}

/** Packages people reach for that no template loads. */
const COMMON = String.raw`\documentclass{article}
\usepackage[utf8]{inputenc}\usepackage[T1]{fontenc}
\usepackage{amsmath,amssymb,amsthm,mathtools,bm}
\usepackage{graphicx,xcolor,booktabs,multirow,longtable,tabularx,array}
\usepackage{caption,subcaption,float,wrapfig,enumitem,geometry,setspace}
\usepackage{fancyhdr,titlesec,microtype,csquotes,siunitx,listings,url}
\usepackage{algorithm,algpseudocode,tikz,pgfplots,natbib,hyperref,cleveref}
\pgfplotsset{compat=1.18}\usetikzlibrary{arrows.meta,positioning,calc}
\newtheorem{theorem}{Theorem}
\begin{document}\tableofcontents\section{One}\textbf{b}\textit{i}\texttt{t}\textsc{s}
\[\mathbb{R}\mathcal{L}\mathfrak{g}\bm{x}\sum_{i}\int\] \SI{3}{\metre}
\begin{theorem}\label{t}T.\end{theorem}\cref{t}
\begin{tikzpicture}\begin{axis}\addplot{x^2};\end{axis}\end{tikzpicture}
\begin{algorithm}\caption{A}\begin{algorithmic}\State $x$\end{algorithmic}\end{algorithm}
\begin{lstlisting}
a
\end{lstlisting}
\begin{tabular}{ll}\toprule a&b\\\bottomrule\end{tabular}\end{document}
`;

mkdirSync(cache, { recursive: true });
const jobs = [
  ...BOOKS.map((book) => ({
    name: book.name,
    project: createLatexProjectFromTemplate(book.source, book.name),
  })),
];
let failed = false;

function typeset(name: string, files: { path: string; body: string }[]) {
  const work = mkdtempSync(join(tmpdir(), "latex-warm-"));
  for (const file of files) {
    mkdirSync(dirname(join(work, file.path)), { recursive: true });
    writeFileSync(join(work, file.path), file.body);
  }
  const started = Date.now();
  const run = spawnSync(
    engine ?? "",
    [
      "--untrusted",
      "--synctex",
      "--color",
      "never",
      "--outdir",
      work,
      join(work, "main.tex"),
    ],
    {
      encoding: "utf8",
      env: {
        PATH: "/usr/bin:/bin",
        HOME: cache,
        XDG_CACHE_HOME: cache,
        NODE_ENV: "production",
      },
    },
  );
  rmSync(work, { recursive: true, force: true });
  if (run.status === 0) {
    console.log(`ok    ${name} (${Date.now() - started} ms)`);
    return;
  }
  failed = true;
  const errors = `${run.stdout}${run.stderr}${run.error ?? ""}`
    .split("\n")
    .filter((line) => /error|!/i.test(line));
  console.error(`FAIL  ${name}\n${errors.slice(0, 6).join("\n")}`);
}

for (const { name, project } of jobs)
  typeset(
    name,
    project.entries.flatMap((entry) =>
      entry.kind === "file" ? [{ path: entry.path, body: entry.content }] : [],
    ),
  );
typeset("Common packages", [{ path: "main.tex", body: COMMON }]);
process.exit(failed ? 1 : 0);
