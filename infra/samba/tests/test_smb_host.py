"""The SMB host, driven from inside the container run.sh boots.

Real systemd, smbd and scripts. Devices sign in with smbprotocol, which can
hold several people's sessions on one TCP connection, as SMB allows.
"""

import fcntl
import functools
import hashlib
import json
import os
import shutil
import socket
import struct
import subprocess
import time
import unittest
import uuid
from contextlib import contextmanager
from pathlib import Path

from smbprotocol.connection import Connection
from smbprotocol.exceptions import SMBException
from smbprotocol.open import (
    CreateDisposition,
    CreateOptions,
    DirectoryAccessMask,
    FileAttributes,
    FileInformationClass,
    FilePipePrinterAccessMask,
    ImpersonationLevel,
    Open,
    ShareAccess,
)
from smbprotocol.session import Session
from smbprotocol.tree import TreeConnect

LIB = Path("/usr/local/lib/deniz-cloud")
NAMESPACE = Path("/srv/deniz-cloud/storage")
STATE = Path("/var/lib/deniz-cloud/smb-host")
EXPORT = STATE / "accounts"
SMB_UNIT = "deniz-cloud-storage-smb.service"
STORAGE_TARGET = "deniz-cloud-storage.target"
HOT_VOLUME = "/mnt/ssd"
STORAGE_UID = 1000

ALICE = "dc-alice-00000001"
BOB = "dc-bob-00000002"
CAROL = "dc-carol-00000003"
ROOTS = {
    ALICE: "10000000-0000-4000-8000-000000000001",
    BOB: "20000000-0000-4000-8000-000000000002",
    CAROL: "30000000-0000-4000-8000-000000000003",
}
SECRETS = {principal: f"secret-of-{principal}-0123456789" for principal in ROOTS}

ANY_SHARE = (
    ShareAccess.FILE_SHARE_READ
    | ShareAccess.FILE_SHARE_WRITE
    | ShareAccess.FILE_SHARE_DELETE
)


def run(*command, env=None):
    return subprocess.run(
        command,
        capture_output=True,
        text=True,
        env={**os.environ, **(env or {})},
        timeout=240,
    )


def must(*command, env=None):
    result = run(*command, env=env)
    if result.returncode != 0:
        raise AssertionError(
            f"{' '.join(command)} exited {result.returncode}\n{result.stdout}{result.stderr}"
        )
    return result.stdout


def script(name, *arguments):
    return (str(LIB / f"posix-smb-{name}.sh"), "--execute", *arguments)


def listed():
    return json.loads(must(*script("credential", "list")))["principals"]


def pending():
    entries = json.loads(must(*script("accounts", "pending")))["pending"]
    return sorted(entry["principal"] for entry in entries)


def import_accounts():
    return json.loads(must(*script("accounts", "import")))


def provision(principal):
    must(
        *script(
            "credential",
            "provision",
            "--principal",
            principal,
            "--account-id",
            ROOTS[principal],
        ),
        env={"POSIX_SMB_SECRET": SECRETS[principal]},
    )


def known_accounts():
    """Account name to whether Samba would let it sign in."""
    accounts = {}
    for line in must("pdbedit", "-L", "-w").splitlines():
        fields = line.split(":")
        if len(fields) > 4:
            accounts[fields[0]] = "D" not in fields[4]
    return accounts


def eventually(condition, seconds=20.0):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if condition():
            return True
        time.sleep(0.2)
    return condition()


def serving():
    return run("systemctl", "is-active", "--quiet", SMB_UNIT).returncode == 0


def listening():
    try:
        socket.create_connection(("127.0.0.1", 445), timeout=2).close()
    except OSError:
        return False
    return True


def smb_addresses():
    """Every address with a listener on the SMB port, wildcards included."""
    return {
        line.split()[3].rsplit(":", 1)[0].strip("[]")
        for line in must("ss", "-Hltn", "sport = :445").splitlines()
    }


def set_free_space(gibibytes):
    """An empty tmpfs has exactly its size free, and costs no memory."""
    must("mount", "-o", f"remount,size={gibibytes}g", HOT_VOLUME)


def forget_devices():
    """What a new machine has: no Samba accounts, users or share routes."""
    for principal in known_accounts():
        must("pdbedit", "-x", "-u", principal)
    for principal in ROOTS:
        run("userdel", principal)
        Path("/srv/deniz-cloud/smb-personal", principal).unlink(missing_ok=True)


def tree_digest(root):
    return {
        str(path.relative_to(root)): (
            hashlib.sha256(path.read_bytes()).hexdigest(),
            path.stat().st_mtime_ns,
        )
        for path in sorted(root.rglob("*"))
        if path.is_file()
    }


@contextmanager
def broken(command):
    """Replaces an installed command with one that fails."""
    target = shutil.which(command)
    if target is None:
        raise AssertionError(f"{command} is not installed")
    stub = Path("/var/tmp/broken-command")
    stub.write_text("#!/bin/sh\necho 'cannot open sessionid.tdb' >&2\nexit 1\n")
    stub.chmod(0o755)
    must("mount", "--bind", str(stub), target)
    try:
        yield
    finally:
        must("umount", target)


@contextmanager
def tailnet_tun(*addresses):
    """Puts a TUN device in place of the suite's tailscale0, as tailscaled does.

    Unlike the stand-in it is point-to-point and has no broadcast address.
    """
    must("ip", "link", "set", "tailscale0", "down")
    must("ip", "link", "set", "tailscale0", "name", "standin0")
    try:
        # The device exists, with a carrier, for as long as this stays open.
        device = os.open("/dev/net/tun", os.O_RDWR)
        try:
            tunsetiff, iff_tun, iff_no_pi = 0x400454CA, 0x0001, 0x1000
            fcntl.ioctl(
                device, tunsetiff, struct.pack("16sH22x", b"tailscale0", iff_tun | iff_no_pi)
            )
            for address in addresses:
                must("ip", "address", "add", address, "dev", "tailscale0")
            must("ip", "link", "set", "tailscale0", "up")
            yield
        finally:
            os.close(device)
    finally:
        must("ip", "link", "set", "standin0", "name", "tailscale0")
        must("ip", "link", "set", "tailscale0", "up")


@contextmanager
def tcp_connection():
    connection = Connection(uuid.uuid4(), "127.0.0.1", 445)
    connection.connect(timeout=20)
    try:
        yield connection
    finally:
        try:
            connection.disconnect(False)
        except (SMBException, OSError):
            pass


def sign_in(connection, principal, secret=None):
    session = Session(
        connection, principal, secret or SECRETS[principal], require_encryption=True
    )
    session.connect()
    return session


def share(session, name="Personal"):
    tree = TreeConnect(session, rf"\\127.0.0.1\{name}")
    tree.connect()
    return tree


def names(tree):
    root = Open(tree, "")
    root.create(
        ImpersonationLevel.Impersonation,
        DirectoryAccessMask.FILE_LIST_DIRECTORY,
        FileAttributes.FILE_ATTRIBUTE_DIRECTORY,
        ANY_SHARE,
        CreateDisposition.FILE_OPEN,
        CreateOptions.FILE_DIRECTORY_FILE,
    )
    try:
        entries = root.query_directory("*", FileInformationClass.FILE_NAMES_INFORMATION)
        found = {entry["file_name"].get_value().decode("utf-16-le") for entry in entries}
    finally:
        root.close()
    return found - {".", ".."}


def open_file(tree, name, access, disposition, options=0):
    handle = Open(tree, name)
    handle.create(
        ImpersonationLevel.Impersonation,
        access,
        FileAttributes.FILE_ATTRIBUTE_NORMAL,
        ANY_SHARE,
        disposition,
        CreateOptions.FILE_NON_DIRECTORY_FILE | options,
    )
    return handle


def read(tree, name):
    handle = open_file(
        tree, name, FilePipePrinterAccessMask.GENERIC_READ, CreateDisposition.FILE_OPEN
    )
    try:
        return handle.read(0, 1024)
    finally:
        handle.close()


def write(tree, name, contents):
    handle = open_file(
        tree,
        name,
        FilePipePrinterAccessMask.GENERIC_WRITE,
        CreateDisposition.FILE_OVERWRITE_IF,
    )
    try:
        handle.write(contents, 0)
    finally:
        handle.close()


def delete(tree, name):
    open_file(
        tree,
        name,
        FilePipePrinterAccessMask.DELETE,
        CreateDisposition.FILE_OPEN,
        CreateOptions.FILE_DELETE_ON_CLOSE,
    ).close()


def on_disk(principal):
    root = NAMESPACE / ROOTS[principal]
    return {path.name: path.read_bytes() for path in root.iterdir()}


class SmbHostTest(unittest.TestCase):
    """Two devices of two people, on a host with plenty of space."""

    maxDiff = None

    def setUp(self):
        must("systemctl", "enable", SMB_UNIT)
        must("systemctl", "start", STORAGE_TARGET)
        must("systemctl", "stop", SMB_UNIT)
        set_free_space(20)
        forget_devices()
        shutil.rmtree(STATE, ignore_errors=True)
        for folder in (*ROOTS.values(), "shared"):
            path = NAMESPACE / folder
            shutil.rmtree(path, ignore_errors=True)
            path.mkdir(mode=0o770)
            os.chown(path, STORAGE_UID, STORAGE_UID)
        provision(ALICE)
        provision(BOB)

    def start(self):
        run("systemctl", "reset-failed", SMB_UNIT)
        must("systemctl", "start", SMB_UNIT)
        # smbd reports ready a moment before it listens.
        self.assertTrue(eventually(listening), "smbd never listened")

    def put(self, principal, name, contents):
        path = NAMESPACE / ROOTS[principal] / name
        path.write_bytes(contents)
        os.chown(path, STORAGE_UID, STORAGE_UID)


def in_both_orders(test):
    """Runs a test once per order of signing in, reporting each on its own."""

    @functools.wraps(test)
    def both(self):
        for first, second in ((ALICE, BOB), (BOB, ALICE)):
            with self.subTest(first=first, second=second):
                self.reset_files()
                test(self, first, second)

    return both


class TwoPeopleOnOneConnectionTest(SmbHostTest):
    def setUp(self):
        super().setUp()
        self.start()

    def reset_files(self):
        for principal in (ALICE, BOB):
            for path in (NAMESPACE / ROOTS[principal]).iterdir():
                path.unlink()
            self.put(principal, f"private-{principal}.txt", principal.encode())
            self.put(principal, "same-name.txt", f"{principal}'s".encode())

    @staticmethod
    def own_names(principal):
        return {f"private-{principal}.txt", "same-name.txt"}

    def assert_own_share(self, tree, principal, message):
        other = BOB if principal == ALICE else ALICE
        self.assertEqual(names(tree), self.own_names(principal), message)
        self.assertEqual(read(tree, "same-name.txt"), f"{principal}'s".encode(), message)
        with self.assertRaises(SMBException, msg=message):
            read(tree, f"private-{other}.txt")

    @in_both_orders
    def test_each_sees_only_their_own_personal(self, first, second):
        with tcp_connection() as connection:
            sessions, opened = {}, {}
            for principal in (first, second):
                sessions[principal] = sign_in(connection, principal)
                opened[principal] = share(sessions[principal])
            for principal in (first, second):
                self.assert_own_share(
                    opened[principal], principal, f"{principal}, share opened at sign-in"
                )

    @in_both_orders
    def test_a_share_reopened_after_the_others_sign_in_is_still_ones_own(self, first, second):
        with tcp_connection() as connection:
            sessions = {}
            for principal in (first, second):
                sessions[principal] = sign_in(connection, principal)
                share(sessions[principal]).disconnect()
            # Twice round, so each reopens after the other has.
            for principal in (first, second, first, second):
                self.assert_own_share(
                    share(sessions[principal]), principal, f"{principal}, share reopened"
                )

    @in_both_orders
    def test_a_share_first_opened_after_the_others_sign_in_is_ones_own(self, first, second):
        with tcp_connection() as connection:
            earlier = sign_in(connection, first)
            later = sign_in(connection, second)
            self.assert_own_share(share(earlier), first, f"{first}, signed in first")
            self.assert_own_share(share(later), second, f"{second}, signed in second")

    @in_both_orders
    def test_each_writes_only_to_their_own_personal(self, first, second):
        with tcp_connection() as connection:
            sessions, opened = {}, {}
            for principal in (first, second):
                sessions[principal] = sign_in(connection, principal)
                opened[principal] = share(sessions[principal])
            for principal in (first, second):
                who = principal.encode()
                write(opened[principal], "same-name.txt", b"overwritten by " + who)
                write(opened[principal], f"early-{principal}.txt", who)
                write(share(sessions[principal]), f"late-{principal}.txt", who)
        for principal in (first, second):
            who = principal.encode()
            self.assertEqual(
                on_disk(principal),
                {
                    f"private-{principal}.txt": who,
                    "same-name.txt": b"overwritten by " + who,
                    f"early-{principal}.txt": who,
                    f"late-{principal}.txt": who,
                },
            )

    @in_both_orders
    def test_deleting_a_file_leaves_the_others_file_of_that_name(self, first, second):
        with tcp_connection() as connection:
            earlier = sign_in(connection, first)
            sign_in(connection, second)
            delete(share(earlier), "same-name.txt")
        self.assertNotIn("same-name.txt", on_disk(first))
        self.assertEqual(on_disk(second)["same-name.txt"], f"{second}'s".encode())

    @in_both_orders
    def test_a_failed_sign_in_as_someone_else_changes_nothing(self, first, second):
        with tcp_connection() as connection:
            session = sign_in(connection, first)
            opened = share(session)
            with self.assertRaises(SMBException):
                sign_in(connection, second, "not-the-secret-of-anyone-1234")
            self.assert_own_share(opened, first, f"{first}, share already open")
            self.assert_own_share(share(session), first, f"{first}, share reopened")

    @in_both_orders
    def test_the_other_signing_out_changes_nothing(self, first, second):
        with tcp_connection() as connection:
            staying = sign_in(connection, first)
            opened = share(staying)
            leaving = sign_in(connection, second)
            share(leaving)
            leaving.disconnect(True)
            self.assert_own_share(opened, first, f"{first}, share already open")
            self.assert_own_share(share(staying), first, f"{first}, share reopened")

    @in_both_orders
    def test_files_in_shared_are_credited_to_whoever_wrote_them(self, first, second):
        run_id = uuid.uuid4().hex[:8]
        with tcp_connection() as connection:
            sessions, opened = {}, {}
            for principal in (first, second):
                sessions[principal] = sign_in(connection, principal)
                opened[principal] = share(sessions[principal], "Shared")
            for principal in (first, second):
                write(opened[principal], f"{run_id}-early-{principal}.txt", b"x")
                write(
                    share(sessions[principal], "Shared"),
                    f"{run_id}-late-{principal}.txt",
                    b"x",
                )

        def credited():
            writers = {}
            for line in must("journalctl", "-o", "cat", "--no-pager").splitlines():
                if run_id in line and "|create_file|ok|" in line:
                    writers[line.rsplit("/", 1)[-1]] = line.split("|", 1)[0].split()[-1]
            return writers

        expected = {
            f"{run_id}-{when}-{principal}.txt": principal
            for when in ("early", "late")
            for principal in (first, second)
        }
        eventually(lambda: len(credited()) == len(expected), 5)
        self.assertEqual(credited(), expected)


class PointToPointTailnetTest(SmbHostTest):
    """tailscale0 as on the real host: a TUN device with a /32 and a /128."""

    IPV4 = "100.101.12.7"
    OTHER_IPV4 = "100.88.3.21"
    IPV6 = "fd7a:115c:a1e0::5a01:cb7"
    LOOPBACK = {"127.0.0.1", "::1"}

    def setUp(self):
        super().setUp()
        self.enterContext(tailnet_tun(f"{self.IPV4}/32", f"{self.IPV6}/128"))
        self.start()

    def assert_listens_on_loopback_and(self, *addresses):
        expected = self.LOOPBACK | set(addresses)
        eventually(lambda: smb_addresses() == expected)
        self.assertEqual(smb_addresses(), expected)

    def test_listens_on_loopback_and_both_tailnet_addresses_only(self):
        self.assert_listens_on_loopback_and(self.IPV4, self.IPV6)

    def test_guard_follows_a_changed_ipv4_address(self):
        self.assert_listens_on_loopback_and(self.IPV4, self.IPV6)
        must("ip", "address", "del", f"{self.IPV4}/32", "dev", "tailscale0")
        must("ip", "address", "add", f"{self.OTHER_IPV4}/32", "dev", "tailscale0")
        must(*script("host", "guard"))
        self.assert_listens_on_loopback_and(self.OTHER_IPV4, self.IPV6)


class DeviceCredentialTest(SmbHostTest):
    def setUp(self):
        super().setUp()
        self.start()

    def test_revoke_succeeds_and_the_device_is_no_longer_listed(self):
        self.assertEqual(run(*script("credential", "revoke", "--principal", ALICE)).returncode, 0)
        self.assertEqual(listed(), [BOB])

    def test_revoke_fails_when_sessions_cannot_be_read(self):
        with broken("smbstatus"):
            result = run(*script("credential", "revoke", "--principal", ALICE))
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        # Nothing is left half done that running it again would not finish.
        must(*script("credential", "revoke", "--principal", ALICE))
        self.assertEqual(listed(), [BOB])

    def test_list_fails_when_sessions_cannot_be_read(self):
        with broken("smbstatus"):
            result = run(*script("credential", "list"))
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_list_includes_a_disabled_device_until_its_session_ends(self):
        with tcp_connection() as connection:
            share(sign_in(connection, ALICE))
            must("smbpasswd", "-d", ALICE)
            self.assertFalse(known_accounts()[ALICE])
            self.assertEqual(sorted(listed()), [ALICE, BOB])
        self.assertTrue(eventually(lambda: listed() == [BOB]), listed())


class RestoredAccountsTest(SmbHostTest):
    """Alice's and Carol's devices were live when exported, Bob's revoked."""

    def setUp(self):
        super().setUp()
        provision(CAROL)
        must("smbpasswd", "-d", BOB)
        must(*script("accounts", "export"))
        forget_devices()
        self.imported = import_accounts()

    def test_import_disables_every_account_and_awaits_the_live_ones(self):
        self.assertEqual(known_accounts(), {ALICE: False, BOB: False, CAROL: False})
        self.assertEqual(pending(), [ALICE, CAROL])
        self.assertEqual(listed(), [])

    def test_export_changes_nothing_while_any_are_pending(self):
        before = tree_digest(EXPORT)
        self.assertTrue(before)
        run(*script("accounts", "export"))
        self.assertEqual(tree_digest(EXPORT), before)
        self.assertEqual(pending(), [ALICE, CAROL])

    def test_confirm_enables_only_the_pending_ones(self):
        must(*script("accounts", "confirm"))
        self.assertEqual(known_accounts(), {ALICE: True, BOB: False, CAROL: True})
        self.assertEqual(pending(), [])
        self.assertEqual(sorted(listed()), [ALICE, CAROL])

    def test_a_device_revoked_while_pending_stays_disabled(self):
        must(*script("credential", "revoke", "--principal", CAROL))
        self.assertEqual(pending(), [ALICE])
        must(*script("accounts", "confirm"))
        self.assertIs(known_accounts()[ALICE], True)
        self.assertIsNot(known_accounts().get(CAROL), True)

    def test_import_counts_every_device_still_waiting(self):
        self.assertEqual(self.imported["awaitingConfirmation"], 2)
        # Nothing new to import, and both are still waiting from before.
        self.assertEqual(import_accounts()["awaitingConfirmation"], 2)

    # As after an import that stopped between marking a device and creating it.
    def test_import_counts_a_device_it_has_to_create_again_once(self):
        must("pdbedit", "-x", "-u", CAROL)
        run("userdel", CAROL)
        Path("/srv/deniz-cloud/smb-personal", CAROL).unlink(missing_ok=True)
        self.assertEqual(import_accounts()["awaitingConfirmation"], 2)
        self.assertEqual(pending(), [ALICE, CAROL])

    def test_import_counts_nobody_once_confirmed(self):
        must(*script("accounts", "confirm"))
        self.assertEqual(import_accounts()["awaitingConfirmation"], 0)
        self.assertEqual(pending(), [])

    def test_importing_twice_neither_enables_nor_forgets_anything(self):
        must(*script("accounts", "import"))
        self.assertEqual(known_accounts(), {ALICE: False, BOB: False, CAROL: False})
        self.assertEqual(pending(), [ALICE, CAROL])

    def test_drives_stay_off_until_confirmed_then_work_with_the_old_secret(self):
        self.put(ALICE, "kept.txt", b"kept")
        self.assertNotEqual(run(*script("host", "prepare")).returncode, 0)
        self.assertNotEqual(run("systemctl", "start", SMB_UNIT).returncode, 0)
        must("systemctl", "stop", SMB_UNIT)

        must(*script("accounts", "confirm"))
        must(*script("host", "prepare"))
        self.start()
        with tcp_connection() as connection:
            self.assertEqual(names(share(sign_in(connection, ALICE))), {"kept.txt"})
        with tcp_connection() as connection, self.assertRaises(SMBException):
            sign_in(connection, BOB)


class FreeSpaceTest(SmbHostTest):
    """The floor is 10 GiB, and SMB returns 2 GiB above it."""

    def test_prepare_needs_the_floor_and_accepts_exactly_that(self):
        set_free_space(9)
        self.assertNotEqual(run(*script("host", "prepare")).returncode, 0)
        set_free_space(10)
        must(*script("host", "prepare"))

    def test_guard_leaves_smb_running_at_the_floor(self):
        self.start()
        set_free_space(10)
        must(*script("host", "guard"))
        time.sleep(1)
        self.assertTrue(serving())

    def guard(self):
        """One run of the guard, given time for anything it set going."""
        must(*script("host", "guard"))
        time.sleep(2)

    def stopped_by_the_guard(self):
        self.start()
        set_free_space(9)
        must(*script("host", "guard"))
        self.assertTrue(eventually(lambda: not serving()), "still serving below the floor")

    def assert_comes_back(self):
        must(*script("host", "guard"))
        self.assertTrue(eventually(serving), "did not come back")

    def test_guard_stops_smb_below_the_floor_and_restarts_it_with_space(self):
        self.stopped_by_the_guard()
        # The unit restarts itself after a crash; that must not undo the stop.
        time.sleep(7)
        self.assertFalse(serving())

        set_free_space(11)
        self.guard()
        self.assertFalse(serving(), "came back with too little headroom")

        set_free_space(12)
        self.assert_comes_back()
        self.assertTrue(eventually(listening))
        with tcp_connection() as connection:
            self.assertEqual(names(share(sign_in(connection, ALICE))), set())

    def test_guard_works_again_after_a_full_round(self):
        for _ in range(2):
            self.stopped_by_the_guard()
            set_free_space(13)
            self.assert_comes_back()

    def test_guard_does_not_start_a_disabled_unit_until_it_is_enabled(self):
        self.stopped_by_the_guard()
        must("systemctl", "disable", SMB_UNIT)
        set_free_space(13)
        self.guard()
        self.assertFalse(serving(), "started a disabled unit")
        must("systemctl", "enable", SMB_UNIT)
        self.assert_comes_back()

    def test_guard_does_not_start_smb_while_the_storage_target_is_stopped(self):
        self.stopped_by_the_guard()
        must("systemctl", "stop", STORAGE_TARGET)
        set_free_space(13)
        self.guard()
        self.assertFalse(serving(), "started without the storage target")

        # Disabled meanwhile, or starting the target would start SMB itself.
        must("systemctl", "disable", SMB_UNIT)
        must("systemctl", "start", STORAGE_TARGET)
        self.guard()
        self.assertFalse(serving())
        must("systemctl", "enable", SMB_UNIT)
        self.assert_comes_back()

    def test_guard_does_not_start_smb_the_owner_stopped(self):
        self.start()
        must("systemctl", "stop", SMB_UNIT)
        self.guard()
        self.assertFalse(serving())

    def test_guard_does_not_start_smb_the_owner_stopped_before_space_ran_out(self):
        self.start()
        must("systemctl", "stop", SMB_UNIT)
        set_free_space(9)
        self.guard()
        set_free_space(13)
        self.guard()
        self.assertFalse(serving())

    def test_an_earlier_stop_by_the_guard_does_not_undo_the_owners_later_one(self):
        for how in ("the guard", "the owner"):
            with self.subTest(started_again_by=how):
                self.stopped_by_the_guard()
                set_free_space(13)
                if how == "the guard":
                    self.assert_comes_back()
                else:
                    self.start()
                must("systemctl", "stop", SMB_UNIT)
                self.guard()
                self.assertFalse(serving())


if __name__ == "__main__":
    unittest.main()
