"""Which caching grants smbd hands out: asks for a full RWH lease."""
import json
import sys
import uuid

from smbprotocol.connection import Connection
from smbprotocol.create_contexts import (
    CreateContextName,
    SMB2CreateContextRequest,
    SMB2CreateRequestLeaseV2,
)
from smbprotocol.open import (
    CreateDisposition,
    CreateOptions,
    FileAttributes,
    ImpersonationLevel,
    Open,
    RequestedOplockLevel,
    ShareAccess,
)
from smbprotocol.session import Session
from smbprotocol.tree import TreeConnect

connection = Connection(uuid.uuid4(), "127.0.0.1", 445)
connection.connect()
session = Session(connection, "dc-alice-00000001", "harness-only-secret-0123456789ab")
session.connect()
tree = TreeConnect(session, r"\\127.0.0.1\Personal")
tree.connect()

lease = SMB2CreateRequestLeaseV2()
lease["lease_key"] = uuid.uuid4().bytes
lease["lease_state"] = 7
lease["parent_lease_key"] = bytes(16)
lease["lease_flags"] = 0
lease["epoch"] = bytes(2)
lease["reserved"] = bytes(2)
context = SMB2CreateContextRequest()
context["buffer_name"] = CreateContextName.SMB2_CREATE_REQUEST_LEASE_V2
context["buffer_data"] = lease

handle = Open(tree, sys.argv[1])
responses = handle.create(
    ImpersonationLevel.Impersonation,
    0x0012019F,
    FileAttributes.FILE_ATTRIBUTE_NORMAL,
    ShareAccess.FILE_SHARE_READ,
    CreateDisposition.FILE_OPEN_IF,
    CreateOptions.FILE_NON_DIRECTORY_FILE,
    create_contexts=[context],
    oplock_level=RequestedOplockLevel.SMB2_OPLOCK_LEVEL_LEASE,
)
granted = 0
for response in responses or []:
    if type(response).__name__.startswith("SMB2CreateResponseLease"):
        granted = int(response["lease_state"].get_value())
print(json.dumps({"requested_lease": 7, "granted_lease": granted}))
handle.close()
connection.disconnect()
