#!/usr/bin/env python3
"""Two devices signed in over one TCP connection, run inside the harness.

Usage: one_connection.py SECRET FIRST SECOND. Each device logs on in turn, then
both open Personal (again), and each reports what it finds there.
"""
import json
import sys
import uuid

from smbprotocol.connection import Connection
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

ANY_SHARE = ShareAccess.FILE_SHARE_READ | ShareAccess.FILE_SHARE_WRITE


def open_share(session):
    tree = TreeConnect(session, r"\\127.0.0.1\Personal")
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
    entries = root.query_directory("marker-*", FileInformationClass.FILE_NAMES_INFORMATION)
    found = sorted(entry["file_name"].get_value().decode("utf-16-le") for entry in entries)
    root.close()
    return found


def write(tree, name):
    handle = Open(tree, name)
    handle.create(
        ImpersonationLevel.Impersonation,
        FilePipePrinterAccessMask.GENERIC_WRITE,
        FileAttributes.FILE_ATTRIBUTE_NORMAL,
        ANY_SHARE,
        CreateDisposition.FILE_OVERWRITE_IF,
        CreateOptions.FILE_NON_DIRECTORY_FILE,
    )
    handle.write(b"x", 0)
    handle.close()


def main():
    secret, first, second = sys.argv[1:4]
    connection = Connection(uuid.uuid4(), "127.0.0.1", 445)
    connection.connect()
    seen = {}
    try:
        sessions = {}
        early = {}
        for user in (first, second):
            sessions[user] = Session(connection, user, secret, require_encryption=True)
            sessions[user].connect()
            early[user] = open_share(sessions[user])
            write(early[user], f"marker-{user}")
        for user in (first, second):
            seen[user] = {
                "open_since_logon": names(early[user]),
                "reopened": names(open_share(sessions[user])),
            }
    finally:
        connection.disconnect(True)
    print(json.dumps(seen))


main()
