import "server-only";

import { spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  describeLatexFailure,
  parseLatexDiagnostics,
} from "@repo/latex-editor/compile-log";
import { createCompiler } from "node-latex-compiler";

import { normalizePath } from "@/lib/project/paths";
import { sandboxed } from "./sandbox";
import type { Diagnostic } from "./types";

const TIMEOUT_MS = 120_000;
const MAX_LOG = 256 * 1024;
const MAX_SOURCE_MAP = 256 * 1024 * 1024;
const MAX_PDF = 64 * 1024 * 1024;
const KEEP_CACHES = 40;

const root = () => process.env.LATEX_WORK_DIR || join(tmpdir(), "latex-press");

export interface BuildInput {
  projectId: string;
  main: string;
  files: { path: string; body: string | Uint8Array }[];
}

export interface BuildOutput {
  ok: boolean;
  message: string;
  pdf: Uint8Array | null;
  synctex: Uint8Array | null;
  pages: number;
  log: string;
  diagnostics: Diagnostic[];
}

function enginePath(): string {
  const configured = process.env.LATEX_TECTONIC_PATH?.trim();
  if (configured) return configured;
  const compiler: ReturnType<typeof createCompiler> & {
    tectonicPath?: string;
  } = createCompiler({});
  if (!compiler.tectonicPath) throw new Error("Tectonic is not installed");
  return compiler.tectonicPath;
}

/** `target` as a tree of folders whose files are links into `source`. */
async function linkTree(source: string, target: string): Promise<void> {
  await mkdir(target, { recursive: true });
  const entries = await readdir(source, { withFileTypes: true });
  await Promise.all(
    entries.map((entry) =>
      entry.isDirectory()
        ? linkTree(join(source, entry.name), join(target, entry.name))
        : symlink(join(source, entry.name), join(target, entry.name)),
    ),
  );
}

/**
 * Packages the engine downloads are kept per project. A document can write to
 * its cache by absolute path, so a shared one would let a stranger's project
 * swap out a package this one is about to load. The image's own packages are
 * linked in from a folder the engine may only read.
 */
async function projectCache(projectId: string): Promise<string> {
  const caches = join(root(), "cache");
  const own = join(caches, projectId);
  const exists = await stat(own).then(
    () => true,
    () => false,
  );
  if (!exists) {
    const shipped = process.env.LATEX_TECTONIC_CACHE?.trim();
    if (shipped) await linkTree(shipped, own);
    else await mkdir(own, { recursive: true });
    const all = await readdir(caches);
    if (all.length > KEEP_CACHES) {
      const aged = await Promise.all(
        all.map(async (name) => ({
          name,
          at: (await stat(join(caches, name))).mtimeMs,
        })),
      );
      aged.sort((a, b) => a.at - b.at);
      const spare = aged.slice(0, all.length - KEEP_CACHES);
      await Promise.all(
        spare
          .filter(({ name }) => name !== projectId && !running.has(name))
          .map(({ name }) =>
            rm(join(caches, name), { recursive: true, force: true }),
          ),
      );
    }
  }
  const now = new Date();
  await utimes(own, now, now);
  return own;
}

const running = new Set<string>();

function run(
  workspace: string,
  cache: string,
  main: string,
  onOutput: (text: string) => void,
  signal: AbortSignal,
): Promise<{ code: number | null; timedOut: boolean; output: string }> {
  const engine = enginePath();
  const shipped = process.env.LATEX_TECTONIC_CACHE?.trim();
  const { command, args } = sandboxed(
    engine,
    [
      "--untrusted",
      "--synctex",
      "--keep-logs",
      "--color",
      "never",
      "--outdir",
      workspace,
      join(workspace, main),
    ],
    {
      read: [dirname(engine), ...(shipped ? [shipped] : [])],
      write: [workspace, cache],
    },
  );
  const tidy = (text: string) => text.replaceAll(`${workspace}/`, "");
  return new Promise((done, fail) => {
    let output = "";
    let timedOut = false;
    const child = spawn(command, args, {
      cwd: workspace,
      // Nothing of the server's own environment.
      env: {
        PATH: "/usr/bin:/bin",
        HOME: cache,
        TMPDIR: workspace,
        XDG_CACHE_HOME: cache,
        TECTONIC_UNTRUSTED_MODE: "1",
        NODE_ENV: "production",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const receive = (chunk: string) => {
      if (output.length >= MAX_LOG) return;
      const part = tidy(chunk).slice(0, MAX_LOG - output.length);
      output += part;
      onOutput(part);
    };
    child.stdout.setEncoding("utf8").on("data", receive);
    child.stderr.setEncoding("utf8").on("data", receive);
    const kill = () => child.kill("SIGKILL");
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, TIMEOUT_MS);
    signal.addEventListener("abort", kill, { once: true });
    const settle = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", kill);
    };
    child.once("error", (error) => {
      settle();
      fail(error);
    });
    child.once("close", (code) => {
      settle();
      done({ code, timedOut, output: output.trim() });
    });
  });
}

const read = (path: string) =>
  readFile(path).then(
    (body) => new Uint8Array(body),
    () => null,
  );

export async function build(
  input: BuildInput,
  onOutput: (text: string) => void,
  signal: AbortSignal,
): Promise<BuildOutput> {
  await mkdir(root(), { recursive: true });
  const workspace = await mkdtemp(join(root(), "job-"));
  running.add(input.projectId);
  try {
    for (const file of input.files) {
      const path = normalizePath(file.path);
      if (!path) continue;
      const target = join(workspace, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.body);
    }
    const cache = await projectCache(input.projectId);
    const { code, timedOut, output } = await run(
      workspace,
      cache,
      input.main,
      onOutput,
      signal,
    );
    signal.throwIfAborted();
    const stem = basename(input.main).replace(/\.[^.]+$/, "");
    const [pdf, synctex, engineLog] = await Promise.all([
      read(join(workspace, `${stem}.pdf`)),
      read(join(workspace, `${stem}.synctex.gz`)),
      read(join(workspace, `${stem}.log`)),
    ]);
    const fullLog = new TextDecoder()
      .decode(engineLog ?? new Uint8Array())
      .replaceAll(`${workspace}/`, "");
    const tail = fullLog.slice(-MAX_LOG);
    const good =
      code === 0 &&
      pdf !== null &&
      pdf.byteLength <= MAX_PDF &&
      Buffer.from(pdf.subarray(0, 5)).toString("latin1") === "%PDF-";
    if (!good) {
      const diagnostics = timedOut ? [] : parseLatexDiagnostics(output, tail);
      return {
        ok: false,
        message: timedOut
          ? `Stopped after ${TIMEOUT_MS / 1000} seconds`
          : describeLatexFailure("Typesetting stopped", diagnostics),
        pdf: null,
        synctex: null,
        pages: 0,
        log: tail ? `${output}\n\n${tail}` : output,
        diagnostics,
      };
    }
    return {
      ok: true,
      message: "",
      pdf,
      synctex: synctex
        ? gzipSync(
            gunzipSync(synctex, { maxOutputLength: MAX_SOURCE_MAP })
              .toString("utf8")
              .replaceAll(`${workspace}/`, "")
              .replaceAll("./", ""),
          )
        : null,
      pages: Number(/\((\d+) pages?/.exec(fullLog)?.[1] ?? 0),
      log: output,
      diagnostics: [],
    };
  } finally {
    running.delete(input.projectId);
    await rm(workspace, { recursive: true, force: true });
  }
}
