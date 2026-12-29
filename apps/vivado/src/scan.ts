/** What a source file declares and mentions, enough to guess tops and order. */
export interface SourceFacts {
  path: string;
  modules: string[];
  packages: string[];
  mentions: Set<string>;
}

/**
 * The code without comments and strings, in one pass. A regular expression
 * takes quadratic time on a file full of unclosed comments.
 */
function stripped(text: string, vhdl: boolean): string {
  const parts: string[] = [];
  let kept = 0;
  let at = 0;
  const until = (end: string, from: number) => {
    const found = text.indexOf(end, from);
    return found < 0 ? text.length : found + end.length;
  };
  while (at < text.length) {
    const two = text.slice(at, at + 2);
    let end = at;
    if (two === (vhdl ? "--" : "//")) end = until("\n", at);
    else if (two === "/*") end = until("*/", at + 2);
    else if (text[at] === '"') {
      end = at + 1;
      while (end < text.length && text[end] !== '"' && text[end] !== "\n") {
        end += !vhdl && text[end] === "\\" ? 2 : 1;
      }
      end = Math.min(text.length, end + 1);
    }
    if (end === at) {
      at += 1;
      continue;
    }
    parts.push(text.slice(kept, at));
    kept = end;
    at = end;
  }
  parts.push(text.slice(kept));
  return parts.join(" ").replace(/\s+/g, " ");
}

const WORD = /[A-Za-z_][A-Za-z0-9_$]*/g;

function collect(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].flatMap((match) =>
    match[1] ? [match[1]] : [],
  );
}

export function readFacts(path: string, text: string): SourceFacts {
  if (/\.vhdl?$/i.test(path)) {
    // VHDL names ignore case.
    const code = stripped(text, true).toLowerCase();
    const modules = collect(code, /\bentity\s+(\w+)\s+is\b/g);
    const packages = collect(code, /\bpackage\s+(?!body\b)(\w+)\s+is\b/g);
    const rest = code
      .replace(/\bentity\s+\w+\s+is\b/g, " ")
      .replace(/\bend\s+(?:entity\s+)?\w+\s*;/g, " ")
      .replace(/\barchitecture\s+\w+\s+of\s+\w+\s+is\b/g, " ")
      .replace(/\bpackage\s+(?:body\s+)?\w+\s+is\b/g, " ");
    return { path, modules, packages, mentions: new Set(rest.match(WORD)) };
  }
  const code = stripped(text, false);
  const modules = collect(
    code,
    /\b(?:module|program)\s+(?:automatic\s+|static\s+)?([A-Za-z_][\w$]*)/g,
  );
  const packages = collect(
    code,
    /\bpackage\s+(?:automatic\s+|static\s+)?([A-Za-z_][\w$]*)/g,
  );
  const rest = code.replace(
    /\b(?:module|program|package)\s+(?:automatic\s+|static\s+)?[A-Za-z_][\w$]*|\bend(?:module|program|package)\s*:\s*\w+/g,
    " ",
  );
  return { path, modules, packages, mentions: new Set(rest.match(WORD)) };
}

/** Modules no other file or module mentions, those named like a top first. */
export function findTops(facts: readonly SourceFacts[]): string[] {
  const mentioned = new Set(facts.flatMap((file) => [...file.mentions]));
  const tops = facts.flatMap((file) =>
    file.modules.filter((name) => !mentioned.has(name)),
  );
  const likely = (name: string) => (/top/i.test(name) ? 0 : 1);
  return [...new Set(tops)].sort(
    (left, right) => likely(left) - likely(right) || left.localeCompare(right),
  );
}

/**
 * Packages before what imports them, and entities before what instantiates
 * them: the compilers read files in the order given. A cycle keeps path order.
 */
export function compileOrder(facts: readonly SourceFacts[]): string[] {
  const owners = new Map<string, SourceFacts>();
  for (const file of facts) {
    for (const name of [...file.packages, ...file.modules]) {
      if (!owners.has(name)) owners.set(name, file);
    }
  }
  const ordered: string[] = [];
  const visited = new Set<SourceFacts>();
  const visit = (file: SourceFacts) => {
    if (visited.has(file)) return;
    visited.add(file);
    for (const name of file.mentions) {
      const owner = owners.get(name);
      if (owner && owner !== file) visit(owner);
    }
    ordered.push(file.path);
  };
  for (const file of [...facts].sort((a, b) => a.path.localeCompare(b.path))) {
    visit(file);
  }
  return ordered;
}
