"""posix-storage-migrate.sh --execute on two real ext4 volumes.

It accepts only the production paths and takes each volume's UUID from its
block device, so this mounts loop devices where the disks would be.
"""

import hashlib
import json
import os
import subprocess
import unittest
from pathlib import Path

SCRIPT = "/repo/infra/scripts/posix-storage-migrate.sh"
SNAPSHOT_ID = "posix-gate0-20260805T124412Z"
BRANCH_IDS = {
    "ssd": "10000000-0000-4000-8000-000000000001",
    "hdd": "20000000-0000-4000-8000-000000000002",
}
# Fixed, because blkid remembers the UUID of a loop device it has seen before.
VOLUME_UUIDS = {
    "ssd": "60000000-0000-4000-8000-000000000001",
    "hdd": "60000000-0000-4000-8000-000000000002",
}
FOLDER_ID = "40000000-0000-4000-8000-000000000004"
FILE_ID = "50000000-0000-4000-8000-000000000006"
OWNER_ID = "30000000-0000-4000-8000-000000000003"
STAMP = {"createdAt": "2026-07-01T10:00:00Z", "updatedAt": "2026-07-02T10:00:00Z"}

WORK = Path("/var/tmp/migrate-test")
JOURNALS = Path("/var/lib/deniz-cloud/posix-migration")
SOURCE = Path("/mnt/ssd/storage/shared")
TARGET = Path("/mnt/ssd/deniz-cloud/namespace/shared")
CONTENTS = b"ssd-source"

ATTRIBUTES = {
    # Samba ends every stream it stores with a NUL.
    "user.DosStream.AFP_AfpInfo:$DATA": b"AFP\x00\x00\x01\x00" + bytes(50) + b"\x00",
    "user.one-nul": b"text\x00",
    "user.three-nuls": b"text\x00\x00\x00",
    "user.only-nul": b"\x00",
    "user.empty": b"",
    "user.newline": b"text\n",
    "user.newline-nul": b"text\n\x00",
    "user.every-byte": bytes(range(256)),
    "user.looks-hex": b"0x41",
    "user.looks-base64": b"0sQUJD",
}


def must(*command):
    subprocess.run(command, check=True, capture_output=True, text=True)


def write_json(path, *records):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(record) + "\n" for record in records))


def attributes(path):
    return {
        name: os.getxattr(path, name)
        for name in os.listxattr(path)
        if name.startswith("user.")
    }


class StorageMigrateTest(unittest.TestCase):
    maxDiff = None

    def setUp(self):
        WORK.mkdir(exist_ok=True)
        # The other tests keep a tmpfs here; the script needs one plain mount.
        must("umount", "/mnt/ssd")
        self.addCleanup(must, "mount", "-t", "tmpfs", "-o", "size=20g", "tmpfs", "/mnt/ssd")
        for tier, branch_id in BRANCH_IDS.items():
            self.mount_volume(tier, branch_id)

        JOURNALS.mkdir(parents=True, exist_ok=True)
        for journal in JOURNALS.iterdir():
            journal.unlink()
        snapshot = Path("/mnt/hdd/backups", SNAPSHOT_ID)
        write_json(
            snapshot / "manifest.json", {"schemaVersion": 1, "snapshotId": SNAPSHOT_ID}
        )
        digest = hashlib.sha256((snapshot / "manifest.json").read_bytes()).hexdigest()
        (snapshot / "SHA256SUMS").write_text(f"{digest}  manifest.json\n")

        docker = WORK / "bin" / "docker"
        docker.parent.mkdir(exist_ok=True)
        docker.write_text("#!/bin/sh\necho false\n")
        docker.chmod(0o755)

        SOURCE.mkdir()
        (SOURCE / "file.txt").write_bytes(CONTENTS)
        for name, value in ATTRIBUTES.items():
            os.setxattr(SOURCE / "file.txt", name, value)
            os.setxattr(SOURCE, name, value)
        self.write_inventory()

    def mount_volume(self, tier, branch_id):
        image, mount = WORK / f"{tier}.img", Path("/mnt", tier)
        image.unlink(missing_ok=True)
        must("truncate", "-s", "64M", str(image))
        must("mkfs.ext4", "-q", "-b", "4096", "-U", VOLUME_UUIDS[tier], str(image))
        mount.mkdir(exist_ok=True)
        must("mount", "-o", "loop", str(image), str(mount))
        self.addCleanup(must, "umount", str(mount))
        (mount / "storage").mkdir()
        write_json(
            mount / "deniz-cloud/namespace/.denizcloud-branch.json",
            {
                "schemaVersion": 1,
                "role": tier,
                "filesystemUuid": VOLUME_UUIDS[tier],
                "branchId": branch_id,
                "createdAt": "2026-08-05T12:44:12Z",
            },
        )

    def write_inventory(self):
        write_json(
            WORK / "inventory.jsonl",
            {
                "schemaVersion": 1,
                "event": "inventory-summary",
                "manifestSchema": "deniz-cloud-posix-migration-v1",
                "allGreen": True,
                "database": {"files": {"count": 1}, "folders": {"count": 1}},
            },
            {
                "schemaVersion": 1,
                "event": "migration-folder",
                "id": FOLDER_ID,
                "name": "shared",
                "ownerId": None,
                "parentId": None,
                "path": "/shared",
                "sourcePath": str(SOURCE),
                "targetRelativePath": "shared",
                "targetTier": "ssd",
                **STAMP,
            },
            {
                "schemaVersion": 1,
                "event": "migration-file",
                "allocatedBlocks512": 8,
                "checksum": hashlib.sha256(CONTENTS).hexdigest(),
                "folderId": FOLDER_ID,
                "id": FILE_ID,
                "mimeType": "text/plain",
                "name": "file.txt",
                "ownerId": OWNER_ID,
                "path": "/shared/file.txt",
                "sizeBytes": len(CONTENTS),
                "sourcePath": str(SOURCE / "file.txt"),
                "targetRelativePath": "shared/file.txt",
                "targetTier": "ssd",
                **STAMP,
            },
        )

    def migrate(self):
        return subprocess.run(
            [
                SCRIPT,
                "--execute",
                "--inventory",
                str(WORK / "inventory.jsonl"),
                "--snapshot-id",
                SNAPSHOT_ID,
            ],
            capture_output=True,
            text=True,
            env={
                **os.environ,
                "PATH": f"{WORK / 'bin'}:{os.environ['PATH']}",
                "POSIX_MIGRATION_CURRENT_SNAPSHOT_ID": SNAPSHOT_ID,
                "POSIX_MIGRATION_SSD_BRANCH_ID": BRANCH_IDS["ssd"],
                "POSIX_MIGRATION_HDD_BRANCH_ID": BRANCH_IDS["hdd"],
            },
        )

    def assert_migrates(self):
        result = self.migrate()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_attributes_arrive_byte_for_byte(self):
        self.assert_migrates()
        self.assertEqual((TARGET / "file.txt").read_bytes(), CONTENTS)
        self.assertEqual(attributes(TARGET / "file.txt"), ATTRIBUTES)
        self.assertEqual(attributes(TARGET), ATTRIBUTES)
        self.assertEqual(attributes(SOURCE / "file.txt"), ATTRIBUTES)

    def test_a_second_run_accepts_what_the_first_one_wrote(self):
        self.assert_migrates()
        self.assert_migrates()

    def test_a_different_ending_fails_the_verification(self):
        self.assert_migrates()
        for name, altered in (
            ("user.one-nul", b"text"),
            ("user.one-nul", b"text\x00\x00"),
            ("user.three-nuls", b"text\x00\x00"),
            ("user.only-nul", b""),
            ("user.empty", b"\x00"),
            ("user.newline-nul", b"text\n"),
        ):
            with self.subTest(name=name, altered=altered):
                os.setxattr(TARGET / "file.txt", name, altered)
                try:
                    result = self.migrate()
                finally:
                    os.setxattr(TARGET / "file.txt", name, ATTRIBUTES[name])
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("xattrs differ", result.stderr)
        self.assert_migrates()


if __name__ == "__main__":
    unittest.main()
