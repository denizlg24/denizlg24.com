import type * as Y from "yjs";

import { getJson, messageOf } from "@/lib/api";
import type { BuildSummary } from "@/lib/compile/types";
import { anchorSpan } from "@/lib/project/anchor";
import {
  listFiles,
  mainFile,
  proposals,
  type TextFile,
} from "@/lib/project/doc";
import type { Reference } from "@/lib/references";
import type { ToolCall, ToolInputs } from "./assistant";

export interface ToolHost {
  doc: Y.Doc;
  person: string;
  canWrite: boolean;
  build: BuildSummary | null;
}

const MOST_LINES = 400;
const MOST_CHARACTERS = 24_000;

function textAt(doc: Y.Doc, path: string): TextFile {
  const wanted = path.replace(/^\.?\//, "").toLowerCase();
  const file = listFiles(doc).find(
    (entry) => entry.path.toLowerCase() === wanted,
  );
  if (!file) throw new Error(`There is no file called ${path}.`);
  if (file.kind !== "text") throw new Error(`${path} is not a text file.`);
  return file;
}

function readLines(source: string, from = 1, to = Number.MAX_SAFE_INTEGER) {
  const lines = source.split("\n");
  const last = Math.min(lines.length, to, from + MOST_LINES - 1);
  let out = "";
  let at = from;
  for (; at <= last; at += 1) {
    const line = `${at}\t${lines[at - 1] ?? ""}\n`;
    if (out.length + line.length > MOST_CHARACTERS) break;
    out += line;
  }
  return at <= Math.min(lines.length, to)
    ? `${out}(${lines.length} lines in all; read on from line ${at})`
    : out;
}

function propose(host: ToolHost, input: ToolInputs["propose_edit"]): string {
  if (!host.canWrite)
    throw new Error("This person can only read the project. Answer in words.");
  const file = textAt(host.doc, input.path);
  const source = file.text.toString();
  let from = source.length;
  if (input.find) {
    from = source.indexOf(input.find);
    if (from < 0)
      throw new Error(
        "`find` does not occur in the file. Copy it exactly, without line numbers.",
      );
    if (source.indexOf(input.find, from + 1) >= 0)
      throw new Error("`find` occurs more than once. Include more around it.");
  }
  if (input.find === input.replace)
    throw new Error("That edit changes nothing.");
  const after =
    !input.find && source && !source.endsWith("\n")
      ? `\n${input.replace}`
      : input.replace;
  const open = [...proposals(host.doc).values()].some(
    (proposal) =>
      proposal.state === "open" &&
      proposal.file === file.id &&
      proposal.before === input.find &&
      proposal.after === after,
  );
  if (open) throw new Error("That edit is already waiting for a decision.");
  proposals(host.doc).set(crypto.randomUUID(), {
    file: file.id,
    ...anchorSpan(file.text, { from, to: from + input.find.length }),
    before: input.find,
    after,
    why: input.why,
    by: host.person,
    at: Date.now(),
    state: "open",
  });
  return "Offered. The authors decide.";
}

async function run(host: ToolHost, call: ToolCall): Promise<string> {
  const { doc } = host;
  switch (call.toolName) {
    case "list_files": {
      const main = mainFile(doc)?.id;
      return listFiles(doc)
        .map((file) =>
          file.kind === "text"
            ? `${file.path} (${file.text.length} characters${file.id === main ? ", typeset" : ""})`
            : `${file.path} (file, ${file.asset.size} bytes)`,
        )
        .join("\n");
    }
    case "read_file": {
      const { path, fromLine, toLine } = call.input;
      return (
        readLines(textAt(doc, path).text.toString(), fromLine, toLine) ||
        "(empty)"
      );
    }
    case "search": {
      const phrase = call.input.phrase.toLowerCase();
      const hits = listFiles(doc).flatMap((file) =>
        file.kind === "text"
          ? file.text
              .toString()
              .split("\n")
              .flatMap((line, index) =>
                line.toLowerCase().includes(phrase)
                  ? [`${file.path}:${index + 1}: ${line.trim().slice(0, 240)}`]
                  : [],
              )
          : [],
      );
      if (!hits.length) return "No match.";
      return hits.length > 60
        ? `${hits.slice(0, 60).join("\n")}\n(${hits.length} matches in all)`
        : hits.join("\n");
    }
    case "read_problems": {
      if (!host.build) return "It has not been typeset yet.";
      if (host.build.ok && !host.build.diagnostics.length)
        return "The last build succeeded without errors.";
      const listed = host.build.diagnostics
        .slice(0, 12)
        .map((entry) =>
          [
            `${entry.file ?? "?"}:${entry.line ?? "?"} ${entry.message}`,
            entry.context,
          ]
            .filter(Boolean)
            .join("\n"),
        )
        .join("\n\n");
      return listed || host.build.log.slice(-4_000);
    }
    case "find_papers": {
      const { references } = await getJson<{ references: Reference[] }>(
        `/api/references?q=${encodeURIComponent(call.input.query)}`,
      );
      return references.length
        ? references
            .slice(0, 6)
            .map((entry) => `${entry.citations} citations\n${entry.bibtex}`)
            .join("\n\n")
        : "Nothing found.";
    }
    case "propose_edit":
      return propose(host, call.input);
  }
}

/** A tool's answer, or the reason it had none, which the model can act on. */
export async function runTool(host: ToolHost, call: ToolCall): Promise<string> {
  try {
    return await run(host, call);
  } catch (error) {
    return `Error: ${messageOf(error)}`;
  }
}
