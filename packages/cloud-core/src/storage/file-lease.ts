import { dlopen, FFIType } from "bun:ffi";
import { type FileHandle, lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";

/**
 * Linux file leases, used to ask the kernel whether anyone else has a file
 * open.
 *
 * A write lease is granted only when no other open file description exists on
 * the inode, a read lease only when nobody has it open for writing. That covers
 * every holder: smbd and the API through mergerfs, and anything on the branch
 * itself. While a lease is held a new open waits, and the kernel reports the
 * break as pending, which is how a move learns it was raced.
 *
 * Needs ownership of the file or CAP_LEASE. Off Linux there are no leases and
 * no SMB server, so everything reads as unused.
 */
export interface HeldLease {
  /** False once someone has tried to open the file since the lease was taken. */
  intact(): boolean;
  release(): Promise<void>;
}

export interface OpenFileGuard {
  /** Null when the file is open elsewhere, or that cannot be ruled out. */
  claim(path: string): Promise<HeldLease | null>;
  openForWrite(path: string): Promise<boolean>;
}

const F_RDLCK = 0;
const F_WRLCK = 1;
const F_UNLCK = 2;
const F_SETSIG = 10;
const F_SETLEASE = 1024;
const F_GETLEASE = 1025;
// Ignored by default. The default break signal, SIGIO, kills the process.
const SIGURG = 23;

type Fcntl = (fd: number, command: number, argument: number) => number;

let fcntl: Fcntl | null = null;

function loadFcntl(): Fcntl {
  if (fcntl) return fcntl;
  const library = dlopen("libc.so.6", {
    fcntl: {
      args: [FFIType.i32, FFIType.i32, FFIType.i32],
      returns: FFIType.i32,
    },
  });
  fcntl = library.symbols.fcntl;
  return fcntl;
}

async function lease(path: string, type: number): Promise<FileHandle | null> {
  const call = loadFcntl();
  const handle = await open(path, "r");
  if (
    call(handle.fd, F_SETSIG, SIGURG) === 0 &&
    call(handle.fd, F_SETLEASE, type) === 0
  ) {
    return handle;
  }
  await handle.close();
  return null;
}

const linuxGuard: OpenFileGuard = {
  async claim(path) {
    const handle = await lease(path, F_WRLCK);
    if (!handle) return null;
    const call = loadFcntl();
    return {
      intact: () => call(handle.fd, F_GETLEASE, 0) === F_WRLCK,
      async release() {
        call(handle.fd, F_SETLEASE, F_UNLCK);
        await handle.close();
      },
    };
  },
  async openForWrite(path) {
    const handle = await lease(path, F_RDLCK);
    if (!handle) return true;
    loadFcntl()(handle.fd, F_SETLEASE, F_UNLCK);
    await handle.close();
    return false;
  },
};

const unguarded: OpenFileGuard = {
  async claim() {
    return { intact: () => true, release: async () => {} };
  },
  async openForWrite() {
    return false;
  },
};

export const openFileGuard: OpenFileGuard =
  process.platform === "linux" ? linuxGuard : unguarded;

/** Whether the file, or any file below the folder, is open for writing. */
export async function openForWriteBelow(
  guard: OpenFileGuard,
  path: string,
): Promise<boolean> {
  try {
    const stats = await lstat(path);
    if (stats.isFile()) return await guard.openForWrite(path);
    if (!stats.isDirectory()) return false;
    for (const name of await readdir(path)) {
      if (await openForWriteBelow(guard, join(path, name))) return true;
    }
    return false;
  } catch (error) {
    // Gone since it was listed, so nobody is writing to it under this name.
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}
