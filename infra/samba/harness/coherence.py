#!/usr/bin/env python3
"""Behaviour of the running harness seen through the macOS SMB client.

Usage: run.sh up new && python3 coherence.py
"""
import json
import os
import subprocess
import tempfile
import time
import unicodedata

NAME = os.environ.get("SMB_HARNESS_NAME", "deniz-smb-harness")
SECRET = "harness-only-secret-0123456789ab"
ALICE = "10000000-0000-4000-8000-000000000001"
BOB = "20000000-0000-4000-8000-000000000002"
MERGED = "/srv/deniz-cloud/storage"


def inside(script, check=True):
    done = subprocess.run(
        ["docker", "exec", NAME, "bash", "-c", script],
        capture_output=True,
        text=True,
        timeout=60,
    )
    if check and done.returncode != 0:
        raise RuntimeError(f"{script}: {done.stderr}")
    return done.stdout.strip()


def api(script):
    """A write as the API makes it: uid 1000, straight into the merged tree."""
    return inside(
        f"cd {MERGED}/{ALICE} && setpriv --reuid=1000 --regid=1000 --clear-groups "
        f"bash -c '{script}'"
    )


def host(arguments):
    return json.loads(inside(f"cd /repo/infra/samba/harness && bun host.ts {arguments}"))


def mount(user, share):
    path = tempfile.mkdtemp(prefix="smbh-")
    url = f"//{user}:{SECRET}@127.0.0.1:4450/{share}"
    for attempt in range(4):
        if subprocess.run(["mount_smbfs", "-N", url, path], timeout=60).returncode == 0:
            return path
        time.sleep(3)
    os.rmdir(path)
    return None


def unmount(path):
    if subprocess.run(["umount", path], capture_output=True).returncode != 0:
        subprocess.run(["diskutil", "unmount", "force", path], capture_output=True)
    try:
        os.rmdir(path)
    except OSError:
        pass


def read(path):
    try:
        with open(path, "rb") as handle:
            return handle.read().decode()
    except OSError as error:
        return f"<{error.strerror}>"


def report(name, value):
    print(json.dumps({name: value}, ensure_ascii=False), flush=True)


def replace_rename_delete(root):
    api("printf one > doc.txt")
    report("read_before", read(f"{root}/doc.txt"))
    api("printf two-longer > .new && mv .new doc.txt")
    report("after_api_replace", read(f"{root}/doc.txt"))
    # Same size and same second: nothing but a fresh read can tell these apart.
    api("printf three-long > .new && touch -r doc.txt .new && mv .new doc.txt")
    report("after_api_replace_same_size_mtime", read(f"{root}/doc.txt"))
    api("mv doc.txt renamed.txt")
    report("after_api_rename_old_name", read(f"{root}/doc.txt"))
    report("after_api_rename_new_name", read(f"{root}/renamed.txt"))
    api("rm renamed.txt")
    report("after_api_delete", read(f"{root}/renamed.txt"))


def open_handles(root):
    api("printf original > held.txt")
    with open(f"{root}/held.txt", "r+b", buffering=0) as handle:
        handle.seek(0, os.SEEK_END)
        handle.write(b"+client")
        os.fsync(handle.fileno())
        report("busy_while_client_writes", host(f"busy {ALICE}/held.txt"))
        report("mover_while_client_writes", host(f"move {ALICE}/held.txt hdd"))
        handle.write(b"+more")
    time.sleep(1)
    report("busy_after_close", host(f"busy {ALICE}/held.txt"))
    report("content_after_close", read(f"{root}/held.txt"))
    with open(f"{root}/held.txt", "rb", buffering=0) as handle:
        handle.read(1)
        report("busy_while_client_reads", host(f"busy {ALICE}/held.txt"))
        report("mover_while_client_reads", host(f"move {ALICE}/held.txt hdd"))
    time.sleep(1)
    report("mover_raced_write", host(f"move-raced {ALICE}/held.txt hdd"))
    report("mover_closed", host(f"move {ALICE}/held.txt hdd"))
    report("branches", inside(f"ls /branches/ssd/{ALICE}/held.txt /branches/hdd/{ALICE}/held.txt 2>/dev/null || true"))
    report("leftover_partials", inside("find /branches -name '*.partial'"))
    report("content_after_move", read(f"{root}/held.txt"))
    with open(f"{root}/held.txt", "ab") as handle:
        handle.write(b"+on-hdd")
    report("content_after_write_on_hdd", inside(f"cat {MERGED}/{ALICE}/held.txt"))
    report("mover_back", host(f"move {ALICE}/held.txt ssd"))
    report("content_after_move_back", read(f"{root}/held.txt"))


def names(root):
    created = [
        "colon:name.txt",
        'quote"less<more>.txt',
        "pipe|star*question?.txt",
        "trailing space ",
        "trailing dot.",
        "Ünïcode — Café 日本語 🎉.txt",
        unicodedata.normalize("NFD", "décomposé.txt"),
        ".DS_Store",
    ]
    os.mkdir(f"{root}/names")
    for name in created:
        try:
            with open(f"{root}/names/{name}", "w") as handle:
                handle.write("x")
        except OSError as error:
            report("create_failed", [name, error.strerror])
    # An extended attribute without a stream module goes into an AppleDouble file.
    subprocess.run(["xattr", "-w", "com.example.tag", "v", f"{root}/names/colon:name.txt"])
    report("mac_listing", sorted(os.listdir(f"{root}/names")))
    report("disk_listing", inside(f"ls -A {MERGED}/{ALICE}/names").split("\n"))
    report("windows_like_listing", smbclient("Personal", "cd names; ls"))
    report("case_insensitive_open", read(f"{root}/names/.ds_store"))


def protected_metadata(root):
    """No name a client can pick reaches the attributes the server trusts."""
    target = f"{MERGED}/{ALICE}/guarded.txt"
    api("printf x > guarded.txt")
    inside(f"setfattr -n security.denizcloud.id -v real-id {target}")
    for name in ["security.denizcloud.id", "user.denizcloud.id", "denizcloud.id"]:
        subprocess.run(["xattr", "-w", name, "forged", f"{root}/guarded.txt"], capture_output=True)
        smbclient("Personal", f'put /etc/hostname "guarded.txt:{name}"')
    report("protected_xattr_after_forgery", inside(f"getfattr --only-values -n security.denizcloud.id {target}"))
    report("xattrs_after_forgery", inside(f"getfattr -d -m- --absolute-names {target} | grep -o '^[^=#]*' || true").split("\n"))


def client_metadata(root):
    source = tempfile.NamedTemporaryFile(delete=False).name
    subprocess.run(["xattr", "-w", "com.example.tag", "kept", source], check=True)
    copied = subprocess.run(["cp", source, f"{root}/tagged.txt"], capture_output=True, text=True)
    os.unlink(source)
    report("cp_with_xattr", [copied.returncode, copied.stderr.strip()[-80:]])
    report("move_tagged", host(f"move {ALICE}/tagged.txt hdd"))
    tag = subprocess.run(["xattr", "-p", "com.example.tag", f"{root}/tagged.txt"], capture_output=True, text=True)
    report("tag_after_move", tag.stdout.strip())


def smbclient(share, command, user="dc-alice-00000001"):
    out = inside(
        f"smbclient //127.0.0.1/{share} -U '{user}%{SECRET}' "
        f"--client-protection=encrypt -c '{command}' 2>&1",
        check=False,
    )
    return [line.rstrip() for line in out.split("\n") if line.strip()][:14]


def isolation():
    api("printf secret > alice-only.txt")
    report("bob_personal", smbclient("Personal", "ls", "dc-bob-00000002"))
    report("bob_traversal", smbclient("Personal", f"get ../{ALICE}/alice-only.txt /dev/stdout", "dc-bob-00000002"))
    report("bob_shared_traversal", smbclient("Shared", f"get ../{ALICE}/alice-only.txt /dev/stdout", "dc-bob-00000002"))
    inside(f"ln -sfn ../{ALICE} {MERGED}/{BOB}/escape")
    report("bob_symlink_escape", smbclient("Personal", "get escape/alice-only.txt /dev/stdout", "dc-bob-00000002"))
    inside(f"rm {MERGED}/{BOB}/escape")
    report("guest", smbclient("Shared", "ls", "nobody"))
    report("unencrypted", inside(f"smbclient //127.0.0.1/Shared -U 'dc-bob-00000002%{SECRET}' --client-protection=off -c ls 2>&1", check=False)[-200:])
    report("smb2", inside(f"smbclient //127.0.0.1/Shared -U 'dc-bob-00000002%{SECRET}' -m SMB2_10 -c ls 2>&1", check=False)[-200:])


def one_connection():
    """A second logon on a connection must not repoint the first one's share."""
    devices = ["dc-alice-00000001", "dc-bob-00000002"]
    for order in (devices, devices[::-1]):
        inside(f"rm -f {MERGED}/{ALICE}/marker-* {MERGED}/{BOB}/marker-*")
        seen = json.loads(inside(f"python3 /repo/infra/samba/harness/one_connection.py {SECRET} {' '.join(order)}"))
        own = all(found == [f"marker-{user}"] for user, views in seen.items() for found in views.values())
        report(f"one_connection_{order[0][3:-9]}_first", {"each_sees_only_its_own": own, "seen": seen})


def reconnect_and_revoke(root):
    api("printf still-here > again.txt")
    held = open(f"{root}/again.txt", "rb", buffering=0)
    inside("for p in $(smbstatus -s /etc/samba/deniz-cloud-storage.conf --json | jq -r '.sessions[].server_id.pid'); do kill -9 $p; done")
    time.sleep(2)
    report("read_after_dropped_connection", read(f"{root}/again.txt"))
    try:
        report("handle_open_across_drop", held.read().decode())
    except OSError as error:
        report("handle_open_across_drop", f"<{error.strerror}>")
    finally:
        try:
            held.close()
        except OSError:
            pass
    report("sessions_before_revoke", json.loads(inside("/repo/infra/scripts/posix-smb-credential.sh --execute sessions"))["sessions"][:2])
    report("revoke", json.loads(inside("/repo/infra/scripts/posix-smb-credential.sh --execute revoke --principal dc-alice-00000001")))
    report("read_after_revoke", read(f"{root}/again.txt"))
    report("new_session_after_revoke", smbclient("Shared", "ls"))
    report("principals_after_revoke", json.loads(inside("/repo/infra/scripts/posix-smb-credential.sh --execute list")))


def audit():
    report("audit_operations", inside("grep -ho 'smbd_audit: .*' /var/log/syslog | awk -F'|' '{print $3\":\"$4\":\"$5}' | sort | uniq -c"))


def main():
    report("lease_probe", json.loads(inside("python3 /repo/infra/samba/harness/probe.py probe.txt")))
    root = mount("dc-alice-00000001", "Personal")
    assert root
    try:
        replace_rename_delete(root)
        open_handles(root)
        names(root)
        client_metadata(root)
        protected_metadata(root)
        isolation()
        one_connection()
        shared = mount("dc-alice-00000001", "Shared")
        if shared:
            with open(f"{shared}/dropped.txt", "w") as handle:
                handle.write("s")
            unmount(shared)
        audit()
        reconnect_and_revoke(root)
    finally:
        unmount(root)


main()
