export interface Dropped {
  file: File;
  /** The folders it was in, below whatever was dropped. */
  folder: string;
}

const MOST = 500;
const HIDDEN = /^(?:\.|__MACOSX$|Thumbs\.db$)/;

const readFile = (entry: FileSystemFileEntry): Promise<File> =>
  new Promise((done, fail) => entry.file(done, fail));

async function readFolder(
  entry: FileSystemDirectoryEntry,
): Promise<FileSystemEntry[]> {
  const reader = entry.createReader();
  const found: FileSystemEntry[] = [];
  for (;;) {
    // Chrome hands over a hundred at a time, and nothing once it is done.
    const some = await new Promise<FileSystemEntry[]>((done, fail) =>
      reader.readEntries(done, fail),
    );
    if (!some.length) return found;
    found.push(...some);
  }
}

const isFile = (entry: FileSystemEntry): entry is FileSystemFileEntry =>
  entry.isFile;
const isFolder = (entry: FileSystemEntry): entry is FileSystemDirectoryEntry =>
  entry.isDirectory;

/**
 * Everything in a drop, folders opened. Call it inside the drop event: the
 * browser empties the transfer as soon as the handler returns.
 */
export async function readDropped(transfer: DataTransfer): Promise<Dropped[]> {
  const loose = [...transfer.files];
  const entries = [...transfer.items].flatMap(
    (item) => (item.kind === "file" && item.webkitGetAsEntry()) || [],
  );
  if (!entries.length) return loose.map((file) => ({ file, folder: "" }));
  const found: Dropped[] = [];
  const walk = async (entry: FileSystemEntry, folder: string) => {
    if (HIDDEN.test(entry.name)) return;
    if (found.length >= MOST)
      throw new Error(`That is more than ${MOST} files. Import it as a ZIP.`);
    if (isFile(entry)) found.push({ file: await readFile(entry), folder });
    else if (isFolder(entry)) {
      const inside = folder ? `${folder}/${entry.name}` : entry.name;
      for (const child of await readFolder(entry)) await walk(child, inside);
    }
  };
  for (const entry of entries) await walk(entry, "");
  return found;
}
