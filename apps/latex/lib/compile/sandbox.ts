import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";

/**
 * Tectonic's own `--untrusted` only turns off shell escape. A document can
 * still \input any file the process can read and \openout over any it can
 * write, by absolute path or through `..`, which on a public server means the
 * environment of the process next door. Landlock closes that: the engine sees
 * its own build folder, its project's package cache and the system's shared
 * libraries, and nothing else exists.
 */
const READ = "execute,read-file,read-dir";
const WRITE =
  "execute,read-file,read-dir,write,truncate,make-reg,make-dir,remove-file,remove-dir,refer";

const SYSTEM_DIRS = ["/usr", "/lib", "/lib64", "/etc/ssl", "/etc/fonts"];
const SYSTEM_FILES = [
  "/etc/ld.so.cache",
  "/etc/resolv.conf",
  "/etc/hosts",
  "/etc/nsswitch.conf",
  "/etc/gai.conf",
  "/dev/urandom",
];

const CPU_SECONDS = 90;
const FILE_BYTES = 128 * 1024 * 1024;
const MEMORY_BYTES = 3 * 1024 * 1024 * 1024;

export class SandboxUnavailableError extends Error {
  constructor() {
    super("Typesetting is not available on this server");
    this.name = "SandboxUnavailableError";
  }
}

export interface Jail {
  read: string[];
  write: string[];
}

export function sandboxed(
  command: string,
  args: string[],
  jail: Jail,
): { command: string; args: string[] } {
  if (process.platform !== "linux") {
    // A developer's own machine, typesetting their own files.
    if (process.env.NODE_ENV !== "production") return { command, args };
    if (process.env.LATEX_UNSAFE_NO_SANDBOX === "1") return { command, args };
    throw new SandboxUnavailableError();
  }
  const rule = (access: string, path: string) => [
    "--landlock-rule",
    `path-beneath:${access}:${path}`,
  ];
  return {
    command: "/usr/bin/prlimit",
    args: [
      `--cpu=${CPU_SECONDS}`,
      `--fsize=${FILE_BYTES}`,
      `--as=${MEMORY_BYTES}`,
      "--core=0",
      // setpriv exits instead of running the command when the kernel refuses,
      // so there is no path on which the engine runs unconfined.
      "/usr/bin/setpriv",
      "--no-new-privs",
      "--landlock-access",
      "fs",
      ...SYSTEM_DIRS.filter(existsSync).flatMap((path) => rule(READ, path)),
      ...SYSTEM_FILES.filter(existsSync).flatMap((path) =>
        rule("read-file", path),
      ),
      ...rule("read-file,write", "/dev/null"),
      ...jail.read.flatMap((path) => rule(READ, path)),
      ...jail.write.flatMap((path) => rule(WRITE, path)),
      command,
      ...args,
    ],
  };
}

let confined: Promise<boolean> | undefined;

/**
 * Whether this machine can confine a document at all. Part of the health check,
 * so a release on a kernel without Landlock never replaces a working one.
 */
export function canConfine(): Promise<boolean> {
  confined ??= (async () => {
    try {
      const { command, args } = sandboxed("/usr/bin/true", [], {
        read: [],
        write: [],
      });
      await promisify(execFile)(command, args);
      return true;
    } catch (error) {
      console.error("Documents cannot be confined here", error);
      return false;
    }
  })();
  return confined;
}
