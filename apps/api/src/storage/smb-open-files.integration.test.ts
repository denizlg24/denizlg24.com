import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Folder, StorageFile } from "@repo/cloud-core";
import { files, folders } from "@repo/cloud-core/db/schema";
import { StorageServiceError } from "@repo/cloud-core/storage";
import { eq } from "drizzle-orm";

import {
  API,
  createSmbHarness,
  errorCode,
  filesBelow,
  type SmbHarness,
  STORAGE_ORIGIN,
  type TestAccount,
} from "./smb.test-support";

/**
 * Needs a migrated, disposable Postgres whose database name ends in `_test`:
 * the auth, user and project tables are truncated.
 */
const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

let harness: SmbHarness;
let ana: TestAccount;
let counter = 0;

beforeAll(async () => {
  if (!DATABASE_URL) return;
  harness = await createSmbHarness(DATABASE_URL);
  ana = await harness.createAccount("ana");
}, 30_000);

afterAll(async () => {
  if (DATABASE_URL) await harness.close();
});

beforeEach(() => {
  if (!DATABASE_URL) return;
  harness.host.reset();
});

const onDisk = (path: string) => join(harness.namespaceRoot, path);
const read = (path: string) => readFile(onDisk(path), "utf8");
const openOnADrive = (path: string) =>
  harness.host.openForWriting.add(path.replace(/^\//, ""));

async function folderIn(parent: Folder, name: string): Promise<Folder> {
  await harness.service.createFolder(await harness.principalOf(ana), {
    name,
    parentId: parent.id,
  });
  const [folder] = await harness.db
    .select()
    .from(folders)
    .where(eq(folders.path, `${parent.path}/${name}`));
  if (!folder) throw new Error("the folder was not created");
  return folder;
}

/** A folder of its own in the shared root, so no test sees another's files. */
async function freshFolder(): Promise<Folder> {
  counter += 1;
  await harness.service.roots(await harness.principalOf(ana));
  const [shared] = await harness.db
    .select()
    .from(folders)
    .where(eq(folders.path, "/shared"));
  if (!shared) throw new Error("no shared root");
  return folderIn(shared, `area_${counter}`);
}

const deleteFolder = (folder: Folder, recursive: boolean) =>
  harness.call(
    "DELETE",
    `/api/storage/folders/${folder.id}${recursive ? "?recursive=true" : ""}`,
    ana,
  );

async function folderRow(id: string): Promise<Folder | undefined> {
  const [row] = await harness.db
    .select()
    .from(folders)
    .where(eq(folders.id, id));
  return row;
}

async function put(
  folder: Folder,
  name: string,
  contents: string,
  service = harness.service,
) {
  return service.putFile(
    await harness.principalOf(ana),
    folder,
    name,
    new Request(`${API}/put`, {
      method: "PUT",
      body: contents,
      headers: { "Content-Length": String(contents.length) },
    }),
  );
}

async function fileRow(id: string): Promise<StorageFile | undefined> {
  const [row] = await harness.db.select().from(files).where(eq(files.id, id));
  return row;
}

async function refusal(attempt: Promise<unknown>): Promise<{
  status: number;
  code: string;
} | null> {
  try {
    await attempt;
    return null;
  } catch (error) {
    if (!(error instanceof StorageServiceError)) throw error;
    return { status: error.status, code: error.code };
  }
}

const FILE_IN_USE = { status: 409, code: "FILE_IN_USE" };

describeDb("a file a drive client has open for writing", () => {
  it("cannot be deleted", async () => {
    const folder = await freshFolder();
    const { file } = await put(folder, "notes.txt", "draft");
    openOnADrive(file.path);

    const response = await harness.call(
      "DELETE",
      `/api/storage/files/${file.id}`,
      ana,
    );
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe("FILE_IN_USE");
    expect(await read(file.path)).toBe("draft");
    expect(await fileRow(file.id)).toEqual(file);

    // Closing it is all it takes.
    harness.host.openForWriting.clear();
    expect(
      (await harness.call("DELETE", `/api/storage/files/${file.id}`, ana))
        .status,
    ).toBe(200);
    expect(existsSync(onDisk(file.path))).toBe(false);
  });

  it("cannot be overwritten by an upload in its place", async () => {
    const folder = await freshFolder();
    const { file } = await put(folder, "notes.txt", "draft");
    openOnADrive(file.path);
    expect(await refusal(put(folder, "notes.txt", "replacement"))).toEqual(
      FILE_IN_USE,
    );
    expect(await read(file.path)).toBe("draft");
    expect(await fileRow(file.id)).toEqual(file);
    expect(await filesBelow(onDisk(folder.path))).toEqual(["notes.txt"]);
    expect(await filesBelow(harness.uploadsPath)).toEqual([]);
  });

  it("cannot be overwritten by a copy", async () => {
    const folder = await freshFolder();
    const { file: source } = await put(folder, "source.txt", "source");
    const { file: target } = await put(folder, "target.txt", "target");
    openOnADrive(target.path);
    expect(
      await refusal(
        harness.service.copyFile(
          await harness.principalOf(ana),
          source,
          folder,
          "target.txt",
        ),
      ),
    ).toEqual(FILE_IN_USE);
    expect(await read(target.path)).toBe("target");
    expect(await fileRow(target.id)).toEqual(target);
    expect(await filesBelow(onDisk(folder.path))).toEqual([
      "source.txt",
      "target.txt",
    ]);
  });

  it("stops the deletion of the folder around it, which stays whole", async () => {
    const folder = await freshFolder();
    const { file: closed } = await put(folder, "a_closed.txt", "closed");
    const { file: open } = await put(folder, "b_open.txt", "open");
    openOnADrive(open.path);
    const response = await harness.call(
      "DELETE",
      `/api/storage/folders/${folder.id}?recursive=true`,
      ana,
    );
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe("FILE_IN_USE");
    expect(await read(open.path)).toBe("open");
    expect(await read(closed.path)).toBe("closed");
    expect(await fileRow(open.id)).toEqual(open);
    expect(await fileRow(closed.id)).toEqual(closed);
  });

  it("stops the deletion of a folder further up", async () => {
    const outer = await freshFolder();
    const inner = await folderIn(await folderIn(outer, "b"), "c");
    const { file } = await put(inner, "open.txt", "open");
    openOnADrive(file.path);
    const response = await deleteFolder(outer, true);
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe("FILE_IN_USE");
    expect(await read(file.path)).toBe("open");
    expect(await fileRow(file.id)).toEqual(file);
  });

  it("does not hold up a sibling folder whose name is the start of its own", async () => {
    const outer = await freshFolder();
    const doomed = await folderIn(outer, "b");
    const sibling = await folderIn(outer, "bc");
    const { file: inside } = await put(doomed, "closed.txt", "closed");
    const { file: open } = await put(sibling, "open.txt", "open");
    openOnADrive(open.path);
    expect((await deleteFolder(doomed, true)).status).toBe(200);
    expect(existsSync(onDisk(doomed.path))).toBe(false);
    expect(await fileRow(inside.id)).toBeUndefined();
    expect(await read(open.path)).toBe("open");
    expect(await fileRow(open.id)).toEqual(open);
  });

  it("is looked for once, for the whole tree being deleted", async () => {
    const folder = await freshFolder();
    const inner = await folderIn(folder, "inner");
    await put(folder, "one.txt", "1");
    await put(inner, "two.txt", "2");
    harness.host.openForWriteQuestions.length = 0;
    expect((await deleteFolder(folder, true)).status).toBe(200);
    expect(harness.host.openForWriteQuestions).toEqual([
      folder.path.replace(/^\//, ""),
    ]);
  });

  // The index can lag behind a drive, so a folder it has nothing in may still
  // be one somebody is writing into.
  it("stops a plain delete of a folder the index still thinks is empty", async () => {
    const folder = await freshFolder();
    openOnADrive(`${folder.path}/arriving.mov`);
    const response = await deleteFolder(folder, false);
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe("FILE_IN_USE");
    expect(existsSync(onDisk(folder.path))).toBe(true);
    expect(await folderRow(folder.id)).toEqual(folder);
  });

  it("can be renamed", async () => {
    const folder = await freshFolder();
    const { file } = await put(folder, "notes.txt", "draft");
    openOnADrive(file.path);
    const response = await harness.call(
      "PATCH",
      `/api/storage/files/${file.id}`,
      ana,
      { filename: "renamed.txt" },
    );
    expect(response.status).toBe(200);
    expect(await read(`${folder.path}/renamed.txt`)).toBe("draft");
    expect(existsSync(onDisk(file.path))).toBe(false);
  });

  it("does not hold up the files beside it", async () => {
    const folder = await freshFolder();
    const { file: open } = await put(folder, "open.txt", "open");
    const { file: closed } = await put(folder, "closed.txt", "closed");
    openOnADrive(open.path);
    await put(folder, "closed.txt", "newer");
    expect(await read(closed.path)).toBe("newer");
    expect(
      (await harness.call("DELETE", `/api/storage/files/${closed.id}`, ana))
        .status,
    ).toBe(200);
  });
});

describeDb("a host that is not there to say what is open", () => {
  for (const code of ["UNAVAILABLE", "NOT_FOUND"] as const) {
    it(`does not block a delete (${code})`, async () => {
      const folder = await freshFolder();
      const { file } = await put(folder, "notes.txt", "draft");
      openOnADrive(file.path);
      harness.host.openForWriteFailure = code;
      expect(
        (await harness.call("DELETE", `/api/storage/files/${file.id}`, ana))
          .status,
      ).toBe(200);
      expect(existsSync(onDisk(file.path))).toBe(false);
    });

    it(`does not block an overwrite (${code})`, async () => {
      const folder = await freshFolder();
      const { file } = await put(folder, "notes.txt", "draft");
      harness.host.openForWriteFailure = code;
      await put(folder, "notes.txt", "replacement");
      expect(await read(file.path)).toBe("replacement");
    });

    it(`does not block deleting a folder (${code})`, async () => {
      const folder = await freshFolder();
      await put(folder, "notes.txt", "draft");
      harness.host.openForWriteFailure = code;
      expect((await deleteFolder(folder, true)).status).toBe(200);
      expect(existsSync(onDisk(folder.path))).toBe(false);
    });
  }
});

describeDb("a host that was reached but could not check", () => {
  const UNKNOWN = { status: 503, code: "STORAGE_METADATA_UNAVAILABLE" };

  for (const code of ["CHECK_FAILED", "BAD_REQUEST"] as const) {
    it(`refuses a delete and keeps the file (${code})`, async () => {
      const folder = await freshFolder();
      const { file } = await put(folder, "notes.txt", "draft");
      harness.host.openForWriteFailure = code;
      const response = await harness.call(
        "DELETE",
        `/api/storage/files/${file.id}`,
        ana,
      );
      expect(response.status).toBe(503);
      expect(await errorCode(response)).toBe("STORAGE_METADATA_UNAVAILABLE");
      expect(await read(file.path)).toBe("draft");
      expect(await fileRow(file.id)).toEqual(file);
    });

    it(`refuses an overwrite and leaves nothing staged (${code})`, async () => {
      const folder = await freshFolder();
      const { file } = await put(folder, "notes.txt", "draft");
      harness.host.openForWriteFailure = code;
      expect(await refusal(put(folder, "notes.txt", "replacement"))).toEqual(
        UNKNOWN,
      );
      expect(await read(file.path)).toBe("draft");
      expect(await fileRow(file.id)).toEqual(file);
      expect(await filesBelow(onDisk(folder.path))).toEqual(["notes.txt"]);
      expect(await filesBelow(harness.uploadsPath)).toEqual([]);
    });

    it(`refuses a copy over a file (${code})`, async () => {
      const folder = await freshFolder();
      const { file: source } = await put(folder, "source.txt", "source");
      const { file: target } = await put(folder, "target.txt", "target");
      harness.host.openForWriteFailure = code;
      expect(
        await refusal(
          harness.service.copyFile(
            await harness.principalOf(ana),
            source,
            folder,
            "target.txt",
          ),
        ),
      ).toEqual(UNKNOWN);
      expect(await read(target.path)).toBe("target");
      expect(await fileRow(target.id)).toEqual(target);
      expect(await filesBelow(onDisk(folder.path))).toEqual([
        "source.txt",
        "target.txt",
      ]);
    });

    it(`refuses to delete a folder, which stays whole (${code})`, async () => {
      const folder = await freshFolder();
      const { file } = await put(folder, "notes.txt", "draft");
      harness.host.openForWriteFailure = code;
      const response = await deleteFolder(folder, true);
      expect(response.status).toBe(503);
      expect(await errorCode(response)).toBe("STORAGE_METADATA_UNAVAILABLE");
      expect(await read(file.path)).toBe("draft");
      expect(await fileRow(file.id)).toEqual(file);
      expect(await folderRow(folder.id)).toEqual(folder);
    });

    it(`refuses a plain delete of an empty folder (${code})`, async () => {
      const folder = await freshFolder();
      harness.host.openForWriteFailure = code;
      const response = await deleteFolder(folder, false);
      expect(response.status).toBe(503);
      expect(await errorCode(response)).toBe("STORAGE_METADATA_UNAVAILABLE");
      expect(existsSync(onDisk(folder.path))).toBe(true);
      expect(await folderRow(folder.id)).toEqual(folder);
    });
  }

  it("does not get in the way of a file that is new", async () => {
    const folder = await freshFolder();
    harness.host.openForWriteFailure = "CHECK_FAILED";
    const { file } = await put(folder, "fresh.txt", "first");
    expect(await read(file.path)).toBe("first");
  });
});

// A metadata service from before the drives existed rejects the question. Where
// no drives are offered there is nobody to protect from the change.
describeDb("a host too old to be asked what is open", () => {
  const changes: [
    string,
    (
      file: StorageFile,
      folder: Folder,
      service: SmbHarness["service"],
    ) => Promise<unknown>,
    string | null,
  ][] = [
    [
      "delete",
      async (file, _folder, service) =>
        service.deleteFile(await harness.principalOf(ana), file.id),
      null,
    ],
    [
      "overwrite",
      (_file, folder, service) =>
        put(folder, "notes.txt", "replacement", service),
      "replacement",
    ],
    [
      "folder delete",
      async (_file, folder, service) =>
        service.deleteFolder(await harness.principalOf(ana), folder.id, true),
      null,
    ],
  ];

  for (const [change, attempt, after] of changes) {
    it(`does not block a ${change} when drives are off`, async () => {
      const folder = await freshFolder();
      const { file } = await put(folder, "notes.txt", "draft");
      harness.host.openForWriteFailure = "BAD_REQUEST";
      await attempt(
        file,
        folder,
        harness.serviceWith({ drivesEnabled: false }),
      );
      expect(existsSync(onDisk(file.path))).toBe(after !== null);
      if (after !== null) expect(await read(file.path)).toBe(after);
    });

    for (const [state, extras] of [
      ["on", { drivesEnabled: true }],
      ["not mentioned", {}],
    ] as const) {
      it(`blocks a ${change} when drives are ${state}`, async () => {
        const folder = await freshFolder();
        const { file } = await put(folder, "notes.txt", "draft");
        harness.host.openForWriteFailure = "BAD_REQUEST";
        expect(
          await refusal(attempt(file, folder, harness.serviceWith(extras))),
        ).toEqual({ status: 503, code: "STORAGE_METADATA_UNAVAILABLE" });
        expect(await read(file.path)).toBe("draft");
        expect(await fileRow(file.id)).toEqual(file);
        expect(await folderRow(folder.id)).toEqual(folder);
      });
    }

    it(`still blocks a ${change} on a failed check with drives off`, async () => {
      const folder = await freshFolder();
      const { file } = await put(folder, "notes.txt", "draft");
      harness.host.openForWriteFailure = "CHECK_FAILED";
      expect(
        await refusal(
          attempt(file, folder, harness.serviceWith({ drivesEnabled: false })),
        ),
      ).toEqual({ status: 503, code: "STORAGE_METADATA_UNAVAILABLE" });
      expect(await read(file.path)).toBe("draft");
    });
  }
});

describeDb("an upload whose destination appears while it runs", () => {
  const UPLOAD = "uploaded bytes";
  const INTERLOPER = "written over the drive";

  function tus(
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: string,
  ): Promise<Response> {
    return Promise.resolve(
      harness.app.request(`${API}${path}`, {
        method,
        headers: {
          Cookie: ana.cookie,
          Origin: STORAGE_ORIGIN,
          "Tus-Resumable": "1.0.0",
          ...headers,
        },
        body,
      }),
    );
  }

  async function startUpload(folder: Folder, name: string): Promise<string> {
    const encode = (value: string) => Buffer.from(value).toString("base64");
    const response = await tus("POST", "/api/storage/uploads", {
      "Upload-Length": String(UPLOAD.length),
      "Upload-Metadata": `filename ${encode(name)},filetype ${encode("text/plain")},targetFolder ${encode(folder.path)}`,
    });
    if (response.status !== 201) {
      throw new Error(
        `creating the upload answered ${response.status}: ${await response.text()}`,
      );
    }
    const location = response.headers.get("Location");
    const id = location?.split("/").at(-1);
    if (!id) throw new Error("the upload has no location");
    return id;
  }

  const stagedFor = async (id: string) =>
    (await filesBelow(harness.uploadsPath)).filter((path) => path.includes(id));

  const send = (id: string) =>
    tus(
      "PATCH",
      `/api/storage/uploads/${id}`,
      {
        "Content-Type": "application/offset+octet-stream",
        "Upload-Offset": "0",
      },
      UPLOAD,
    );

  it("finishes normally when nothing is in the way", async () => {
    const folder = await freshFolder();
    const id = await startUpload(folder, "photo.txt");
    expect(await stagedFor(id)).toHaveLength(1);
    expect((await send(id)).status).toBe(204);
    expect(await read(`${folder.path}/photo.txt`)).toBe(UPLOAD);
    expect(await filesBelow(onDisk(folder.path))).toEqual(["photo.txt"]);
    expect(await stagedFor(id)).toEqual([]);
  });

  it("is refused when the file was there before the last byte", async () => {
    const folder = await freshFolder();
    const id = await startUpload(folder, "photo.txt");
    await writeFile(onDisk(`${folder.path}/photo.txt`), INTERLOPER);

    const response = await send(id);
    expect(response.status).toBe(409);
    expect(await errorCode(response)).toBe("FILE_EXISTS");
    expect(await read(`${folder.path}/photo.txt`)).toBe(INTERLOPER);
    expect(
      await harness.db
        .select()
        .from(files)
        .where(eq(files.path, `${folder.path}/photo.txt`)),
    ).toEqual([]);
  });

  it("leaves no staging file behind when it is refused", async () => {
    const folder = await freshFolder();
    const id = await startUpload(folder, "photo.txt");
    await writeFile(onDisk(`${folder.path}/photo.txt`), INTERLOPER);
    expect((await send(id)).status).toBe(409);
    expect(await filesBelow(onDisk(folder.path))).toEqual(["photo.txt"]);
    expect(await stagedFor(id)).toEqual([]);
  });

  it("never loses either side's bytes, whichever gets there first", async () => {
    const folder = await freshFolder();
    const outcomes: string[] = [];
    for (let round = 0; round < 60; round += 1) {
      const name = `race_${round}.txt`;
      const destination = onDisk(`${folder.path}/${name}`);
      const id = await startUpload(folder, name);
      // The delays walk the drive's write across the whole finalize.
      const drive = Bun.sleep(round / 5).then(() =>
        writeFile(destination, INTERLOPER, { flag: "wx" }).then(
          () => "created",
          (error: NodeJS.ErrnoException) => error.code ?? "failed",
        ),
      );
      const [response, driveResult] = await Promise.all([send(id), drive]);
      const contents = await readFile(destination, "utf8");
      outcomes.push(`${driveResult} ${response.status} ${contents}`);
    }
    // `wx` succeeding means the drive's file existed first, so the upload has
    // to be the one refused; EEXIST means the upload was already published.
    expect(
      outcomes.filter(
        (outcome) =>
          outcome !== `created 409 ${INTERLOPER}` &&
          outcome !== `EEXIST 204 ${UPLOAD}`,
      ),
    ).toEqual([]);
    expect(
      (await filesBelow(onDisk(folder.path))).filter(
        (path) => !/^race_\d+\.txt$/.test(path),
      ),
    ).toEqual([]);
  }, 30_000);
});
