"""Local fixtures for the route-probe black-box tests.

Everything route-probe talks to runs on this machine: HTTP/HTTPS and TLS
servers on 127.0.0.1 ephemeral ports, a "silent" server that accepts and never
answers, certificates minted with openssl, a tiny authoritative DNS responder
on UDP/TCP port 53, and postgres/redis/mongo in Docker. Expected values come
from the spec (and, for certificate expiry, from the certificate openssl
wrote), never from route-probe's own output.
"""
from __future__ import annotations

from dataclasses import dataclass
import datetime as dt
import http.server
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import shutil
import socket
import ssl
import struct
import subprocess
import tempfile
import threading
import time
from typing import Callable, Dict, List, Mapping, Optional, Sequence, Tuple

REPO_ROOT = Path(__file__).resolve().parents[3]
ROUTE_PROBE = REPO_ROOT / "infra" / "recovery" / "route-probe"
RUN_TIMEOUT = int(os.environ.get("ROUTE_PROBE_TEST_TIMEOUT", "120"))

# TEST-NET-1 (RFC 5737): never routed, so a connection there either hangs
# until the timeout or fails at once; both are "unreachable".
BLACKHOLE = "192.0.2.1"

RESULT_RE = re.compile(
    r"^RESULT (PASS|FAIL) route-probe (current|new|rollback) "
    r"\((\d+) passed, (\d+) failed, (\d+) skipped\)$"
)
ROW_KEYS = {"line", "name", "kind", "target", "status", "observed", "expected", "detail", "note"}
TOP_KEYS = {"tool", "stage", "result", "passed", "failed", "skipped", "rows"}


# --------------------------------------------------------------------------- running

@dataclass
class Run:
    args: Tuple[str, ...]
    status: int
    stdout: str
    stderr: str
    elapsed: float

    @property
    def output(self) -> str:
        return (f"$ route-probe {' '.join(self.args)}\nexit={self.status} elapsed={self.elapsed:.2f}s\n"
                f"--- stdout\n{self.stdout}--- stderr\n{self.stderr}")

    def json(self) -> Dict[str, object]:
        parsed = json.loads(self.stdout)
        if not isinstance(parsed, dict):
            raise AssertionError(f"--json did not print an object\n{self.output}")
        return parsed

    def json_rows(self) -> List[Dict[str, object]]:
        rows = self.json()["rows"]
        if not isinstance(rows, list):
            raise AssertionError(f"rows is not a list\n{self.output}")
        return [row for row in rows if isinstance(row, dict)]

    def json_row(self, name: str) -> Dict[str, object]:
        for row in self.json_rows():
            if row.get("name") == name:
                return row
        raise AssertionError(f"no JSON row named {name!r}\n{self.output}")

    def text_lines(self) -> List[str]:
        return [line for line in self.stdout.splitlines() if line.strip()]

    def text_rows(self) -> List[List[str]]:
        return [split_columns(line) for line in self.text_lines()[:-1]]

    def text_row(self, name: str) -> List[str]:
        for fields in self.text_rows():
            if len(fields) > 1 and fields[1] == name:
                return fields
        raise AssertionError(f"no text row named {name!r}\n{self.output}")

    def result(self) -> Tuple[str, str, int, int, int]:
        lines = self.text_lines()
        match = RESULT_RE.match(lines[-1].strip()) if lines else None
        if match is None:
            raise AssertionError(f"last stdout line is not a RESULT line\n{self.output}")
        return match.group(1), match.group(2), int(match.group(3)), int(match.group(4)), int(match.group(5))


def split_columns(line: str) -> List[str]:
    return re.split(r"\s{2,}", line.strip())


def route_probe(*args: str, env: Optional[Mapping[str, str]] = None, timeout: int = RUN_TIMEOUT) -> Run:
    started = time.monotonic()
    result = subprocess.run([str(ROUTE_PROBE), *args], capture_output=True, text=True, timeout=timeout,
                            env=dict(env) if env is not None else None)
    return Run(tuple(args), result.returncode, result.stdout, result.stderr, time.monotonic() - started)


def env_without_ca_overrides() -> Dict[str, str]:
    env = dict(os.environ)
    env.pop("SSL_CERT_FILE", None)
    env.pop("SSL_CERT_DIR", None)
    return env


# --------------------------------------------------------------------------- sheets

Row = Tuple[str, str, str, str, str, str, str]


def row(name: str, kind: str, target: str, current: str, new: str = "-", rollback: str = "-",
        note: str = "n") -> Row:
    return (name, kind, target, current, new, rollback, note)


def same(name: str, kind: str, target: str, expect: str, note: str = "n") -> Row:
    """A row expecting the same thing at all three stages."""
    return (name, kind, target, expect, expect, expect, note)


HEADER = "# name\tkind\ttarget\texpect_current\texpect_new\texpect_rollback\tnote"


class Scratch:
    """A temp directory under its canonical path, so PATH in messages is unambiguous."""

    def __init__(self) -> None:
        self.root = Path(os.path.realpath(tempfile.mkdtemp(prefix="route-probe-test-")))

    def cleanup(self) -> None:
        shutil.rmtree(self.root, ignore_errors=True)

    def sheet(self, rows: Sequence[Row], name: str = "sheet.tsv", header: bool = True) -> Path:
        lines = ([HEADER] if header else []) + ["\t".join(r) for r in rows]
        return self.raw_sheet(lines, name)

    def raw_sheet(self, lines: Sequence[str], name: str = "sheet.tsv", newline: str = "\n") -> Path:
        path = self.root / name
        path.write_text(newline.join(lines) + newline, encoding="utf-8")
        return path


# --------------------------------------------------------------------------- tcp helpers

def free_port() -> int:
    """A port that was free a moment ago and has nothing listening now."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    return port


class Listener:
    """Accepts connections, counts them, and holds them open without a byte (silent server)."""

    def __init__(self) -> None:
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(64)
        self.sock.settimeout(0.2)
        self.port = self.sock.getsockname()[1]
        self.accepted = 0
        self.held: List[socket.socket] = []
        self.stop_event = threading.Event()
        self.thread = threading.Thread(target=self._loop, daemon=True)
        self.thread.start()

    def _loop(self) -> None:
        while not self.stop_event.is_set():
            try:
                conn, _ = self.sock.accept()
            except (socket.timeout, OSError):
                continue
            self.accepted += 1
            self.held.append(conn)

    def stop(self) -> None:
        self.stop_event.set()
        self.thread.join(2)
        for conn in self.held:
            conn.close()
        self.sock.close()


class ScriptedServer:
    """Runs `script(conn)` for every accepted connection on 127.0.0.1, then closes the connection.

    For replies no real server would send: truncated, split into pieces, or hand-built protocol bytes.
    """

    def __init__(self, script: Callable[[socket.socket], None]) -> None:
        self.script = script
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(16)
        self.sock.settimeout(0.2)
        self.port = self.sock.getsockname()[1]
        self.accepted = 0
        self.stop_event = threading.Event()
        self.thread = threading.Thread(target=self._loop, daemon=True)
        self.thread.start()

    def _serve(self, conn: socket.socket) -> None:
        conn.settimeout(5)
        try:
            self.script(conn)
        except OSError:
            pass
        finally:
            conn.close()

    def _loop(self) -> None:
        while not self.stop_event.is_set():
            try:
                conn, _ = self.sock.accept()
            except (socket.timeout, OSError):
                continue
            self.accepted += 1
            threading.Thread(target=self._serve, args=(conn,), daemon=True).start()

    def stop(self) -> None:
        self.stop_event.set()
        self.thread.join(2)
        self.sock.close()


def read_http_request(conn: socket.socket) -> bytes:
    """Reads up to the blank line that ends a request's headers (the probe sends no body)."""
    data = b""
    while b"\r\n\r\n" not in data:
        chunk = conn.recv(4096)
        if not chunk:
            break
        data += chunk
    return data


def read_exactly(conn: socket.socket, count: int) -> bytes:
    data = b""
    while len(data) < count:
        chunk = conn.recv(count - len(data))
        if not chunk:
            raise OSError("peer closed early")
        data += chunk
    return data


# --------------------------------------------------------------------------- mongo / redis wire bytes

OP_REPLY = 1
OP_QUERY = 2004
OP_MSG = 2013


def _cstring(text: str) -> bytes:
    return text.encode() + b"\x00"


def bson_document(fields: Sequence[Tuple[str, object]]) -> bytes:
    """BSON for a flat document of doubles, booleans and int32s, enough for a hello reply."""
    body = b""
    for name, value in fields:
        if isinstance(value, bool):
            body += b"\x08" + _cstring(name) + (b"\x01" if value else b"\x00")
        elif isinstance(value, int):
            body += b"\x10" + _cstring(name) + struct.pack("<i", value)
        elif isinstance(value, float):
            body += b"\x01" + _cstring(name) + struct.pack("<d", value)
        else:
            raise TypeError(name)
    return struct.pack("<i", len(body) + 5) + body + b"\x00"


HELLO_REPLY = bson_document([("ismaster", True), ("isWritablePrimary", True), ("maxBsonObjectSize", 16777216),
                             ("maxMessageSizeBytes", 48000000), ("maxWriteBatchSize", 100000),
                             ("minWireVersion", 0), ("maxWireVersion", 21), ("ok", 1.0)])


def mongo_reply(request: bytes, document: bytes = HELLO_REPLY) -> bytes:
    """A complete reply to one request: OP_MSG for OP_MSG, OP_REPLY for the legacy OP_QUERY hello."""
    request_id, _, opcode = struct.unpack("<iii", request[4:16])
    if opcode == OP_MSG:
        body = struct.pack("<I", 0) + b"\x00" + document
        reply_opcode = OP_MSG
    else:
        body = struct.pack("<iqii", 0, 0, 0, 1) + document
        reply_opcode = OP_REPLY
    return struct.pack("<iiii", 16 + len(body), 4242, request_id, reply_opcode) + body


def read_mongo_request(conn: socket.socket) -> bytes:
    header = read_exactly(conn, 4)
    (length,) = struct.unpack("<i", header)
    return header + read_exactly(conn, length - 4)


# --------------------------------------------------------------------------- http(s)

ROUTES: Dict[str, Tuple[int, Dict[str, str], bytes]] = {
    "/": (200, {}, b"root ok\n"),
    "/ok": (200, {}, b"all systems healthy\n"),
    "/redirect": (301, {"Location": "/ok"}, b"moved\n"),
    "/found": (302, {"Location": "/ok"}, b"found\n"),
    "/missing": (404, {}, b"healthy but not found\n"),
    "/boom": (500, {}, b"internal error\n"),
}


class _Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _respond(self, send_body: bool) -> None:
        code, headers, body = ROUTES.get(self.path, (404, {}, b"no such route\n"))
        self.send_response(code)
        for key, value in headers.items():
            self.send_header(key, value)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        if send_body:
            self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802
        self._respond(True)

    def do_HEAD(self) -> None:  # noqa: N802
        self._respond(False)

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return


class _QuietServer(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request: object, client_address: object) -> None:
        return


class HttpServer:
    """The routes above, plain HTTP or (with cert/key) HTTPS, on 127.0.0.1."""

    def __init__(self, cert: Optional[Path] = None, key: Optional[Path] = None) -> None:
        self.server = _QuietServer(("127.0.0.1", 0), _Handler)
        if cert is not None and key is not None:
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.load_cert_chain(str(cert), str(key))
            self.server.socket = context.wrap_socket(self.server.socket, server_side=True)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.1},
                                       daemon=True)
        self.thread.start()

    def stop(self) -> None:
        self.server.shutdown()
        self.server.server_close()


class TlsServer:
    """Completes a TLS handshake with one certificate, then closes. Nothing else."""

    def __init__(self, cert: Path, key: Path, bind: Tuple[str, int] = ("127.0.0.1", 0)) -> None:
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.load_cert_chain(str(cert), str(key))
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            self.sock.bind(bind)
        except OSError:
            self.sock.close()
            raise
        self.sock.listen(64)
        self.sock.settimeout(0.2)
        self.port = self.sock.getsockname()[1]
        self.stop_event = threading.Event()
        self.thread = threading.Thread(target=self._loop, daemon=True)
        self.thread.start()

    def _serve(self, conn: socket.socket) -> None:
        conn.settimeout(5)
        try:
            with self.context.wrap_socket(conn, server_side=True) as tls:
                try:
                    tls.recv(1)
                except (OSError, ssl.SSLError):
                    pass
        except (OSError, ssl.SSLError):
            conn.close()

    def _loop(self) -> None:
        while not self.stop_event.is_set():
            try:
                conn, _ = self.sock.accept()
            except (socket.timeout, OSError):
                continue
            threading.Thread(target=self._serve, args=(conn,), daemon=True).start()

    def stop(self) -> None:
        self.stop_event.set()
        self.thread.join(2)
        self.sock.close()


# --------------------------------------------------------------------------- certificates

def have_openssl() -> bool:
    return shutil.which("openssl") is not None


def _openssl(*args: str) -> None:
    subprocess.run(["openssl", *args], check=True, capture_output=True, timeout=60)


@dataclass
class Cert:
    cert: Path
    key: Path
    not_after: dt.datetime

    def days_left_now(self) -> int:
        """Whole days until expiry, rounded down, from the certificate's own notAfter."""
        remaining = (self.not_after - dt.datetime.now(dt.timezone.utc)).total_seconds()
        return math.floor(remaining / 86400)


def _read_not_after(cert: Path) -> dt.datetime:
    out = subprocess.run(["openssl", "x509", "-in", str(cert), "-noout", "-enddate"], check=True,
                         capture_output=True, text=True, timeout=30).stdout.strip()
    value = out.split("=", 1)[1]
    parsed = dt.datetime.strptime(value.replace("  ", " "), "%b %d %H:%M:%S %Y GMT")
    return parsed.replace(tzinfo=dt.timezone.utc)


def self_signed(directory: Path, stem: str, days: int, sans: Sequence[str], cn: str = "route-probe-test") -> Cert:
    cert = directory / f"{stem}.pem"
    key = directory / f"{stem}.key"
    args = ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
            "-keyout", str(key), "-out", str(cert), "-days", str(days), "-subj", f"/CN={cn}"]
    if sans:
        args += ["-addext", "subjectAltName=" + ",".join(f"DNS:{name}" for name in sans)]
    _openssl(*args)
    return Cert(cert, key, _read_not_after(cert))


def openssl_sets_validity_dates() -> bool:
    """Whether this openssl's `req -x509` takes -not_before/-not_after (OpenSSL 3.4 and later)."""
    if not have_openssl():
        return False
    result = subprocess.run(["openssl", "req", "-help"], capture_output=True, text=True, timeout=30)
    return "-not_before" in result.stdout + result.stderr


def not_yet_valid(directory: Path, stem: str, starts_in_days: int, lasts_days: int, sans: Sequence[str]) -> Cert:
    """A self-signed certificate whose validity starts `starts_in_days` from now."""
    now = dt.datetime.now(dt.timezone.utc)
    begins = now + dt.timedelta(days=starts_in_days)
    ends = begins + dt.timedelta(days=lasts_days)
    cert = directory / f"{stem}.pem"
    key = directory / f"{stem}.key"
    args = ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
            "-keyout", str(key), "-out", str(cert), "-subj", f"/CN={stem}",
            "-not_before", begins.strftime("%Y%m%d%H%M%SZ"), "-not_after", ends.strftime("%Y%m%d%H%M%SZ")]
    if sans:
        args += ["-addext", "subjectAltName=" + ",".join(f"DNS:{name}" for name in sans)]
    _openssl(*args)
    return Cert(cert, key, _read_not_after(cert))


@dataclass
class CaChain:
    ca: Path
    leaf: Cert


def ca_signed_localhost(directory: Path, days: int = 60) -> CaChain:
    """A private CA and a leaf for localhost/127.0.0.1 signed by it."""
    ca_key = directory / "ca.key"
    ca_pem = directory / "ca.pem"
    _openssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
             "-keyout", str(ca_key), "-out", str(ca_pem), "-days", str(days + 30),
             "-subj", "/CN=route-probe test CA",
             "-addext", "basicConstraints=critical,CA:TRUE",
             "-addext", "keyUsage=critical,keyCertSign,cRLSign")
    leaf_key = directory / "leaf.key"
    leaf_csr = directory / "leaf.csr"
    leaf_pem = directory / "leaf.pem"
    ext = directory / "leaf.ext"
    ext.write_text("basicConstraints=critical,CA:FALSE\n"
                   "keyUsage=critical,digitalSignature\n"
                   "extendedKeyUsage=serverAuth\n"
                   "subjectAltName=DNS:localhost,IP:127.0.0.1\n"
                   "subjectKeyIdentifier=hash\n"
                   "authorityKeyIdentifier=keyid\n")
    _openssl("req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
             "-keyout", str(leaf_key), "-out", str(leaf_csr), "-subj", "/CN=localhost")
    _openssl("x509", "-req", "-in", str(leaf_csr), "-CA", str(ca_pem), "-CAkey", str(ca_key),
             "-set_serial", "4242", "-days", str(days), "-out", str(leaf_pem), "-extfile", str(ext))
    return CaChain(ca_pem, Cert(leaf_pem, leaf_key, _read_not_after(leaf_pem)))


def ssl_cert_file_is_honoured(ca: Path, port: int) -> bool:
    """Whether a stdlib default context in a fresh python trusts SSL_CERT_FILE here."""
    code = ("import ssl,socket,sys\n"
            "ctx=ssl.create_default_context()\n"
            "s=socket.create_connection(('localhost',int(sys.argv[1])),timeout=5)\n"
            "ctx.wrap_socket(s,server_hostname='localhost').close()\n")
    env = dict(os.environ)
    env["SSL_CERT_FILE"] = str(ca)
    env.pop("SSL_CERT_DIR", None)
    result = subprocess.run(["python3", "-I", "-c", code, str(port)], env=env, capture_output=True, timeout=30)
    return result.returncode == 0


# --------------------------------------------------------------------------- dns

QTYPE = {"A": 1, "CNAME": 5, "TXT": 16, "AAAA": 28}
QTYPE_ANY = 255
Zone = Dict[str, List[Tuple[str, str]]]


def _encode_name(name: str) -> bytes:
    out = b""
    for label in name.rstrip(".").split("."):
        if label:
            encoded = label.encode("ascii")
            out += bytes([len(encoded)]) + encoded
    return out + b"\x00"


def _rdata(rtype: str, value: str) -> bytes:
    if rtype == "A":
        return ipaddress.IPv4Address(value).packed
    if rtype == "AAAA":
        return ipaddress.IPv6Address(value).packed
    if rtype == "CNAME":
        return _encode_name(value)
    if rtype == "TXT":
        out = b""
        for string in value.split(TXT_STRING_SEPARATOR):
            encoded = string.encode("utf-8")
            out += bytes([len(encoded)]) + encoded
        return out
    raise ValueError(rtype)


# One TXT record may hold several character-strings; a zone value joins them with this separator.
TXT_STRING_SEPARATOR = "\x1e"


def txt_strings(*strings: str) -> str:
    """The zone value for one TXT record made of these character-strings, in order."""
    return TXT_STRING_SEPARATOR.join(strings)


def _answer(zone: Zone, qname: str, qtype: int) -> Tuple[int, List[Tuple[str, str, str]]]:
    name = qname.rstrip(".").lower()
    if name not in zone:
        return 3, []
    answers: List[Tuple[str, str, str]] = []
    for _ in range(8):
        records = zone.get(name)
        if records is None:
            break
        cnames = [value for rtype, value in records if rtype == "CNAME"]
        if cnames and qtype != QTYPE["CNAME"]:
            answers.append((name, "CNAME", cnames[0]))
            name = cnames[0].rstrip(".").lower()
            continue
        answers += [(name, rtype, value) for rtype, value in records
                    if qtype == QTYPE_ANY or QTYPE.get(rtype) == qtype]
        break
    return 0, answers


def dns_response(zone: Zone, query: bytes) -> Optional[bytes]:
    if len(query) < 12:
        return None
    ident, flags, qdcount = struct.unpack("!HHH", query[:6])
    if qdcount < 1:
        return None
    offset = 12
    labels: List[str] = []
    while offset < len(query):
        length = query[offset]
        offset += 1
        if length == 0:
            break
        labels.append(query[offset:offset + length].decode("ascii", "replace"))
        offset += length
    if offset + 4 > len(query):
        return None
    qtype, _qclass = struct.unpack("!HH", query[offset:offset + 4])
    question = query[12:offset + 4]
    rcode, answers = _answer(zone, ".".join(labels), qtype)
    out_flags = 0x8000 | 0x0400 | 0x0080 | (flags & 0x0100) | rcode
    body = b""
    for owner, rtype, value in answers:
        rdata = _rdata(rtype, value)
        body += _encode_name(owner) + struct.pack("!HHIH", QTYPE[rtype], 1, 60, len(rdata)) + rdata
    return struct.pack("!HHHHHH", ident, out_flags, 1, len(answers), 0, 0) + question + body


class DnsServer:
    """Authoritative-only responder on port 53 (UDP and TCP), answering loopback clients only."""

    # macOS lets an unprivileged user bind port 53 on the wildcard address but not on 127.0.0.1.
    BIND_ADDRESSES = ("127.0.0.1", "0.0.0.0")

    def __init__(self, zone: Zone) -> None:
        self.zone = zone
        self.queries = 0
        self.udp, self.tcp = self._bind()
        self.tcp.listen(16)
        self.udp.settimeout(0.2)
        self.tcp.settimeout(0.2)
        self.stop_event = threading.Event()
        self.threads = [threading.Thread(target=self._udp_loop, daemon=True),
                        threading.Thread(target=self._tcp_loop, daemon=True)]
        for thread in self.threads:
            thread.start()

    @classmethod
    def _bind(cls) -> Tuple[socket.socket, socket.socket]:
        """Binds UDP and TCP port 53 once each, on the first address that allows both."""
        error: Optional[OSError] = None
        for address in cls.BIND_ADDRESSES:
            udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            tcp = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            tcp.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                udp.bind((address, 53))
                tcp.bind((address, 53))
                return udp, tcp
            except OSError as failure:
                udp.close()
                tcp.close()
                error = failure
        assert error is not None
        raise error

    def reply(self, data: bytes, addr: Tuple[str, int]) -> None:
        """Answers one UDP query; subclasses may answer differently."""
        reply = dns_response(self.zone, data)
        if reply is not None:
            self.udp.sendto(reply, addr)

    def _udp_loop(self) -> None:
        while not self.stop_event.is_set():
            try:
                data, addr = self.udp.recvfrom(4096)
            except (socket.timeout, OSError):
                continue
            if not addr[0].startswith("127."):
                continue
            self.queries += 1
            self.reply(data, addr)

    def _tcp_serve(self, conn: socket.socket) -> None:
        conn.settimeout(5)
        try:
            while True:
                header = conn.recv(2)
                if len(header) < 2:
                    return
                (length,) = struct.unpack("!H", header)
                data = b""
                while len(data) < length:
                    chunk = conn.recv(length - len(data))
                    if not chunk:
                        return
                    data += chunk
                self.queries += 1
                reply = dns_response(self.zone, data)
                if reply is None:
                    return
                conn.sendall(struct.pack("!H", len(reply)) + reply)
        except OSError:
            return
        finally:
            conn.close()

    def _tcp_loop(self) -> None:
        while not self.stop_event.is_set():
            try:
                conn, addr = self.tcp.accept()
            except (socket.timeout, OSError):
                continue
            if not addr[0].startswith("127."):
                conn.close()
                continue
            threading.Thread(target=self._tcp_serve, args=(conn,), daemon=True).start()

    def stop(self) -> None:
        self.stop_event.set()
        for thread in self.threads:
            thread.join(2)
        self.udp.close()
        self.tcp.close()


def truncated_response(query: bytes) -> Optional[bytes]:
    """An empty NOERROR answer to `query` with the TC bit set: "retry over TCP"."""
    if len(query) < 12:
        return None
    ident, flags, qdcount = struct.unpack("!HHH", query[:6])
    if qdcount < 1:
        return None
    offset = 12
    while offset < len(query) and query[offset] != 0:
        offset += 1 + query[offset]
    question = query[12:offset + 5]
    out_flags = 0x8000 | 0x0400 | 0x0200 | 0x0080 | (flags & 0x0100)
    return struct.pack("!HHHHHH", ident, out_flags, 1, 0, 0, 0) + question


def drip(conn: socket.socket, data: bytes, delay: float, limit: float = 60.0) -> None:
    """Sends `data` one byte per `delay` seconds (first byte after one delay), giving up after `limit`."""
    conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    started = time.monotonic()
    for index in range(len(data)):
        if time.monotonic() - started > limit:
            return
        time.sleep(delay)
        conn.sendall(data[index:index + 1])


def hold(conn: socket.socket, limit: float = 60.0) -> None:
    """Keeps `conn` open without sending anything until the peer closes or `limit` passes."""
    conn.settimeout(limit)
    try:
        while conn.recv(4096):
            pass
    except OSError:
        pass


class StallingDnsServer(DnsServer):
    """A resolver on port 53 that stalls, by `mode`:

    - "silent": never answers UDP; TCP connections are accepted and held without a byte.
    - "truncate-hold": answers UDP with TC set; the TCP fallback is accepted, read, and never answered.
    - "truncate-trickle": answers UDP with TC set; the TCP fallback gets a 2-byte length then one byte
      every `delay` seconds, never reaching that length in time.
    """

    def __init__(self, mode: str, delay: float = 0.2) -> None:
        if mode not in ("silent", "truncate-hold", "truncate-trickle"):
            raise ValueError(mode)
        self.mode = mode
        self.delay = delay
        self.tcp_connections = 0
        super().__init__({})

    def reply(self, data: bytes, addr: Tuple[str, int]) -> None:
        if self.mode == "silent":
            return
        reply = truncated_response(data)
        if reply is not None:
            self.udp.sendto(reply, addr)

    def _tcp_serve(self, conn: socket.socket) -> None:
        self.tcp_connections += 1
        try:
            if self.mode == "truncate-trickle":
                conn.settimeout(5)
                header = read_exactly(conn, 2)
                (length,) = struct.unpack("!H", header)
                query = read_exactly(conn, length)
                self.queries += 1
                drip(conn, struct.pack("!H", 512) + query[:2] + b"\x81\x80" + b"\x00" * 508, self.delay)
            hold(conn)
        except OSError:
            return
        finally:
            conn.close()


def other_local_ipv4() -> Optional[str]:
    """A non-loopback IPv4 address of this machine, or None. Sends nothing."""
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect(("192.0.2.1", 9))
        address = probe.getsockname()[0]
    except OSError:
        return None
    finally:
        probe.close()
    return None if address.startswith("127.") or address == "0.0.0.0" else address


def datagram_from_reaches_loopback(source: str) -> bool:
    """Whether a datagram sent from `source` arrives at a socket on 127.0.0.1 here."""
    receiver = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sender = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        receiver.bind(("127.0.0.1", 0))
        receiver.settimeout(1)
        sender.bind((source, 0))
        sender.sendto(b"ping", receiver.getsockname())
        data, addr = receiver.recvfrom(16)
        return data == b"ping" and addr[0] == source
    except OSError:
        return False
    finally:
        receiver.close()
        sender.close()


class SpoofingDnsServer(DnsServer):
    """Answers each UDP query twice: first from `spoof_source` with `spoof_zone`'s answer, then, after
    `delay` seconds, from the resolver's own address with the real zone's answer."""

    def __init__(self, zone: Zone, spoof_zone: Zone, spoof_source: str, delay: float = 0.3) -> None:
        self.spoof_zone = spoof_zone
        self.delay = delay
        self.spoofer = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.spoofer.bind((spoof_source, 0))
        self.spoofed = 0
        super().__init__(zone)

    def reply(self, data: bytes, addr: Tuple[str, int]) -> None:
        forged = dns_response(self.spoof_zone, data)
        if forged is not None:
            self.spoofer.sendto(forged, addr)
            self.spoofed += 1
        genuine = dns_response(self.zone, data)
        if genuine is None:
            return

        def later() -> None:
            time.sleep(self.delay)
            try:
                self.udp.sendto(genuine, addr)
            except OSError:
                pass

        threading.Thread(target=later, daemon=True).start()

    def stop(self) -> None:
        super().stop()
        self.spoofer.close()


# --------------------------------------------------------------------------- docker

def docker_available() -> bool:
    if shutil.which("docker") is None:
        return False
    try:
        return subprocess.run(["docker", "info"], capture_output=True, timeout=30).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def docker_image_present(image: str) -> bool:
    return subprocess.run(["docker", "image", "inspect", image], capture_output=True,
                          timeout=30).returncode == 0


def first_present(images: Sequence[str]) -> Optional[str]:
    for image in images:
        if docker_image_present(image):
            return image
    return None


@dataclass
class Container:
    name: str
    port: int

    def remove(self) -> None:
        subprocess.run(["docker", "rm", "-f", "-v", self.name], capture_output=True, timeout=60)


def start_container(name: str, image: str, container_port: int, env: Mapping[str, str],
                    command: Sequence[str] = ()) -> Container:
    args = ["docker", "run", "-d", "--name", name, "-p", f"127.0.0.1::{container_port}"]
    for key, value in env.items():
        args += ["-e", f"{key}={value}"]
    args += [image, *command]
    subprocess.run(args, check=True, capture_output=True, timeout=120)
    mapped = subprocess.run(["docker", "port", name, f"{container_port}/tcp"], check=True,
                            capture_output=True, text=True, timeout=30).stdout.strip().splitlines()[0]
    return Container(name, int(mapped.rsplit(":", 1)[1]))


def wait_until(container: Container, check: Sequence[str], expect: str, deadline: float = 120) -> None:
    started = time.monotonic()
    while time.monotonic() - started < deadline:
        result = subprocess.run(["docker", "exec", container.name, *check], capture_output=True,
                                text=True, timeout=30)
        if result.returncode == 0 and expect in result.stdout:
            return
        time.sleep(1)
    raise RuntimeError(f"{container.name} not ready after {deadline}s")
