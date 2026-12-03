import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createRootKeyRing,
  DEFAULT_KMS_DIRECTORY,
  equalBytes,
  KMS_KEY_BYTES,
  KmsError,
  loadRootKeyRing,
  newKeyMaterial,
  rootKeyFileName,
  rootKeyId,
  seal,
  unseal,
} from "./index";

const directories: string[] = [];

function keyDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "kms-test-"));
  directories.push(directory);
  return directory;
}

function writeKey(
  directory: string,
  version: number,
  bytes: Buffer = randomBytes(32),
  mode = 0o600,
): Buffer {
  const path = join(directory, `root-${version}.key`);
  writeFileSync(path, bytes);
  chmodSync(path, mode);
  return bytes;
}

function kmsCode(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(KmsError);
    if (error instanceof KmsError) return error.code;
  }
  throw new Error("expected a KmsError");
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("constants and names", () => {
  test("root keys are 32 bytes and live in /etc/deniz-kms by default", () => {
    expect(KMS_KEY_BYTES).toBe(32);
    expect(DEFAULT_KMS_DIRECTORY).toBe("/etc/deniz-kms");
  });

  test("a key id is root-<n> and its file is root-<n>.key", () => {
    expect(rootKeyId(1)).toBe("root-1");
    expect(rootKeyId(12)).toBe("root-12");
    expect(rootKeyFileName("root-3")).toBe("root-3.key");
  });

  test("new key material is 32 random bytes", () => {
    const a = newKeyMaterial();
    const b = newKeyMaterial();
    expect(a.length).toBe(32);
    expect(b.length).toBe(32);
    expect(a.equals(b)).toBe(false);
  });

  test("KmsError answers 503", () => {
    const ring = createRootKeyRing(new Map([["root-1", randomBytes(32)]]));
    try {
      ring.unwrap("root-9", "v1.AAAA", "ctx");
      throw new Error("expected a KmsError");
    } catch (error) {
      expect(error).toBeInstanceOf(KmsError);
      if (error instanceof KmsError) expect(error.status).toBe(503);
    }
  });
});

describe("seal and unseal", () => {
  const key = Buffer.alloc(32, 7);
  const plaintext = Buffer.from("postgres://user:hunter2@db:5432/app");

  test("round-trips under the same key and context", () => {
    const sealed = seal(key, plaintext, "secret-a:v1");
    expect(unseal(key, sealed, "secret-a:v1").equals(plaintext)).toBe(true);
  });

  test("a sealed blob starts with v1.", () => {
    expect(seal(key, plaintext, "ctx").startsWith("v1.")).toBe(true);
  });

  test("the blob does not carry the plaintext in clear or base64", () => {
    const sealed = seal(key, plaintext, "ctx");
    expect(sealed.includes(plaintext.toString("utf8"))).toBe(false);
    expect(sealed.includes(plaintext.toString("base64"))).toBe(false);
  });

  test("sealing the same plaintext twice gives different blobs (fresh IV)", () => {
    expect(seal(key, plaintext, "ctx")).not.toBe(seal(key, plaintext, "ctx"));
  });

  test("an empty plaintext round-trips", () => {
    const sealed = seal(key, Buffer.alloc(0), "ctx");
    expect(unseal(key, sealed, "ctx").length).toBe(0);
  });

  test("a different context fails with KMS_DECRYPT_FAILED", () => {
    const sealed = seal(key, plaintext, "secret-a:v1");
    expect(kmsCode(() => unseal(key, sealed, "secret-b:v1"))).toBe(
      "KMS_DECRYPT_FAILED",
    );
    expect(kmsCode(() => unseal(key, sealed, "secret-a:v2"))).toBe(
      "KMS_DECRYPT_FAILED",
    );
  });

  test("a different key fails with KMS_DECRYPT_FAILED", () => {
    const sealed = seal(key, plaintext, "ctx");
    expect(kmsCode(() => unseal(Buffer.alloc(32, 8), sealed, "ctx"))).toBe(
      "KMS_DECRYPT_FAILED",
    );
  });

  test("a flipped ciphertext byte fails with KMS_DECRYPT_FAILED", () => {
    const sealed = seal(key, plaintext, "ctx");
    const raw = Buffer.from(sealed.slice(3), "base64");
    const last = raw.length - 1;
    raw[last] = (raw[last] ?? 0) ^ 0x01;
    const tampered = `v1.${raw.toString("base64")}`;
    expect(kmsCode(() => unseal(key, tampered, "ctx"))).toBe(
      "KMS_DECRYPT_FAILED",
    );
  });

  test("a blob without the v1. prefix fails with KMS_CIPHERTEXT_FORMAT", () => {
    const sealed = seal(key, plaintext, "ctx");
    expect(kmsCode(() => unseal(key, sealed.slice(3), "ctx"))).toBe(
      "KMS_CIPHERTEXT_FORMAT",
    );
    expect(kmsCode(() => unseal(key, `v2.${sealed.slice(3)}`, "ctx"))).toBe(
      "KMS_CIPHERTEXT_FORMAT",
    );
  });

  test("a blob too short to hold an IV and tag fails with KMS_CIPHERTEXT_FORMAT", () => {
    expect(kmsCode(() => unseal(key, "v1.", "ctx"))).toBe(
      "KMS_CIPHERTEXT_FORMAT",
    );
    expect(
      kmsCode(() =>
        unseal(key, `v1.${Buffer.alloc(4).toString("base64")}`, "ctx"),
      ),
    ).toBe("KMS_CIPHERTEXT_FORMAT");
  });
});

describe("createRootKeyRing", () => {
  test("wraps with the highest version and unwraps with any loaded one", () => {
    const one = randomBytes(32);
    const two = randomBytes(32);
    const oldRing = createRootKeyRing(new Map([["root-1", one]]));
    const wrappedOld = oldRing.wrap(Buffer.from("vault-key"), "vault:alpha");
    expect(wrappedOld.keyId).toBe("root-1");

    const ring = createRootKeyRing(
      new Map([
        ["root-1", one],
        ["root-2", two],
      ]),
    );
    expect(ring.currentKeyId).toBe("root-2");
    expect([...ring.keyIds].sort()).toEqual(["root-1", "root-2"]);
    expect(
      ring
        .unwrap("root-1", wrappedOld.sealed, "vault:alpha")
        .equals(Buffer.from("vault-key")),
    ).toBe(true);

    const wrappedNew = ring.wrap(Buffer.from("vault-key"), "vault:alpha");
    expect(wrappedNew.keyId).toBe("root-2");
    expect(wrappedNew.sealed.startsWith("v1.")).toBe(true);
  });

  test("the highest version is chosen numerically, not lexically", () => {
    const ring = createRootKeyRing(
      new Map([
        ["root-2", randomBytes(32)],
        ["root-10", randomBytes(32)],
        ["root-9", randomBytes(32)],
      ]),
    );
    expect(ring.currentKeyId).toBe("root-10");
  });

  test("has() reports exactly the loaded ids", () => {
    const ring = createRootKeyRing(new Map([["root-1", randomBytes(32)]]));
    expect(ring.has("root-1")).toBe(true);
    expect(ring.has("root-2")).toBe(false);
  });

  test("unwrapping under an unknown key id fails with KMS_KEY_MISSING", () => {
    const one = createRootKeyRing(new Map([["root-1", randomBytes(32)]]));
    const wrapped = one.wrap(Buffer.from("x"), "ctx");
    const other = createRootKeyRing(new Map([["root-2", randomBytes(32)]]));
    expect(kmsCode(() => other.unwrap("root-1", wrapped.sealed, "ctx"))).toBe(
      "KMS_KEY_MISSING",
    );
  });

  test("unwrapping under the right id but the wrong context fails with KMS_DECRYPT_FAILED", () => {
    const ring = createRootKeyRing(new Map([["root-1", randomBytes(32)]]));
    const wrapped = ring.wrap(Buffer.from("x"), "vault:alpha");
    expect(
      kmsCode(() => ring.unwrap("root-1", wrapped.sealed, "vault:bravo")),
    ).toBe("KMS_DECRYPT_FAILED");
  });

  test("unwrapping a malformed blob fails with KMS_CIPHERTEXT_FORMAT", () => {
    const ring = createRootKeyRing(new Map([["root-1", randomBytes(32)]]));
    expect(kmsCode(() => ring.unwrap("root-1", "not-a-blob", "ctx"))).toBe(
      "KMS_CIPHERTEXT_FORMAT",
    );
  });

  test("a same-material ring built twice opens the other's blobs", () => {
    const material = randomBytes(32);
    const a = createRootKeyRing(new Map([["root-1", material]]));
    const b = createRootKeyRing(new Map([["root-1", Buffer.from(material)]]));
    const wrapped = a.wrap(Buffer.from("shared"), "ctx");
    expect(b.unwrap("root-1", wrapped.sealed, "ctx").toString()).toBe("shared");
  });
});

describe("loadRootKeyRing", () => {
  test("loads every root-<n>.key and uses the highest n for new wraps", () => {
    const directory = keyDirectory();
    writeKey(directory, 1);
    writeKey(directory, 2);
    const ring = loadRootKeyRing(directory);
    expect(ring.currentKeyId).toBe("root-2");
    expect([...ring.keyIds].sort()).toEqual(["root-1", "root-2"]);
    expect(ring.wrap(Buffer.from("k"), "ctx").keyId).toBe("root-2");
  });

  test("picks root-10 over root-9", () => {
    const directory = keyDirectory();
    writeKey(directory, 9);
    writeKey(directory, 10);
    expect(loadRootKeyRing(directory).currentKeyId).toBe("root-10");
  });

  test("a ring loaded after a rotation still unwraps what the old ring wrapped", () => {
    const directory = keyDirectory();
    writeKey(directory, 1);
    const before = loadRootKeyRing(directory);
    const wrapped = before.wrap(Buffer.from("vault-key"), "vault:alpha");
    writeKey(directory, 2);
    const after = loadRootKeyRing(directory);
    expect(after.currentKeyId).toBe("root-2");
    expect(
      after.unwrap(wrapped.keyId, wrapped.sealed, "vault:alpha").toString(),
    ).toBe("vault-key");
  });

  test("uses the file's raw bytes as the key", () => {
    const directory = keyDirectory();
    const material = writeKey(directory, 1);
    const loaded = loadRootKeyRing(directory);
    const reference = createRootKeyRing(new Map([["root-1", material]]));
    const wrapped = loaded.wrap(Buffer.from("same-key"), "ctx");
    expect(reference.unwrap("root-1", wrapped.sealed, "ctx").toString()).toBe(
      "same-key",
    );
  });

  test("accepts an owner-only 0400 key", () => {
    const directory = keyDirectory();
    writeKey(directory, 1, randomBytes(32), 0o400);
    expect(loadRootKeyRing(directory).currentKeyId).toBe("root-1");
  });

  test("refuses a 31-byte key with KMS_KEY_LENGTH", () => {
    const directory = keyDirectory();
    writeKey(directory, 1, randomBytes(31));
    expect(kmsCode(() => loadRootKeyRing(directory))).toBe("KMS_KEY_LENGTH");
  });

  test("refuses a 33-byte key with KMS_KEY_LENGTH", () => {
    const directory = keyDirectory();
    writeKey(directory, 1, randomBytes(33));
    expect(kmsCode(() => loadRootKeyRing(directory))).toBe("KMS_KEY_LENGTH");
  });

  test("refuses an empty key file with KMS_KEY_LENGTH", () => {
    const directory = keyDirectory();
    writeKey(directory, 1, Buffer.alloc(0));
    expect(kmsCode(() => loadRootKeyRing(directory))).toBe("KMS_KEY_LENGTH");
  });

  test("refuses a 64-char hex encoding of a key with KMS_KEY_LENGTH", () => {
    const directory = keyDirectory();
    writeKey(directory, 1, Buffer.from(randomBytes(32).toString("hex")));
    expect(kmsCode(() => loadRootKeyRing(directory))).toBe("KMS_KEY_LENGTH");
  });

  test("refuses a group-readable key with KMS_KEY_PERMISSIONS", () => {
    const directory = keyDirectory();
    writeKey(directory, 1, randomBytes(32), 0o640);
    expect(kmsCode(() => loadRootKeyRing(directory))).toBe(
      "KMS_KEY_PERMISSIONS",
    );
  });

  test("refuses an other-readable key with KMS_KEY_PERMISSIONS", () => {
    const directory = keyDirectory();
    writeKey(directory, 1, randomBytes(32), 0o604);
    expect(kmsCode(() => loadRootKeyRing(directory))).toBe(
      "KMS_KEY_PERMISSIONS",
    );
  });

  test("refuses a group-executable key with KMS_KEY_PERMISSIONS", () => {
    const directory = keyDirectory();
    writeKey(directory, 1, randomBytes(32), 0o610);
    expect(kmsCode(() => loadRootKeyRing(directory))).toBe(
      "KMS_KEY_PERMISSIONS",
    );
  });

  test("one bad key among good ones still refuses the load", () => {
    const directory = keyDirectory();
    writeKey(directory, 1);
    writeKey(directory, 2, randomBytes(32), 0o644);
    expect(kmsCode(() => loadRootKeyRing(directory))).toBe(
      "KMS_KEY_PERMISSIONS",
    );
  });

  test("refuses a directory named like a key with KMS_KEY_FILE", () => {
    const directory = keyDirectory();
    writeKey(directory, 1);
    const fake = join(directory, "root-2.key");
    mkdirSync(fake);
    chmodSync(fake, 0o700);
    expect(kmsCode(() => loadRootKeyRing(directory))).toBe("KMS_KEY_FILE");
  });
});

describe("equalBytes", () => {
  test("is true for equal bytes and false otherwise, including length", () => {
    expect(equalBytes(Buffer.from("abc"), Buffer.from("abc"))).toBe(true);
    expect(equalBytes(Buffer.from("abc"), Buffer.from("abd"))).toBe(false);
    expect(equalBytes(Buffer.from("abc"), Buffer.from("abcd"))).toBe(false);
    expect(equalBytes(new Uint8Array(0), new Uint8Array(0))).toBe(true);
  });
});
