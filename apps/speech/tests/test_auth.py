import base64
import json
import socket
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from speech.auth import AccessToken, IssuerUnavailableError, TokenVerifier, bearer_token

AUDIENCE = "https://speech.denizlg24.com"
KID = "k1"
SIGNING_KEY = Ed25519PrivateKey.generate()
OTHER_KEY = Ed25519PrivateKey.generate()


def _jwks(key: Ed25519PrivateKey) -> bytes:
    raw = key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    x = base64.urlsafe_b64encode(raw).rstrip(b"=").decode()
    jwk = {"kty": "OKP", "crv": "Ed25519", "x": x, "kid": KID, "alg": "EdDSA", "use": "sig"}
    return json.dumps({"keys": [jwk]}).encode()


class _JwksHandler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        if self.path in ("/api/auth/jwks", "/elsewhere/keys"):
            body = _jwks(SIGNING_KEY)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_response(404)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def log_message(self, format: str, *args: Any) -> None:
        return


@pytest.fixture(scope="module")
def origin() -> Iterator[str]:
    server = ThreadingHTTPServer(("127.0.0.1", 0), _JwksHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    host, port = server.server_address[0], server.server_address[1]
    yield f"http://{host!s}:{port}"
    server.shutdown()
    server.server_close()


@pytest.fixture
def issuer(origin: str) -> str:
    return f"{origin}/api/auth"


@pytest.fixture
def verifier(issuer: str) -> TokenVerifier:
    return TokenVerifier(issuer, AUDIENCE)


def _claims(issuer: str, **overrides: Any) -> dict[str, Any]:
    now = int(time.time())
    claims: dict[str, Any] = {
        "iss": issuer,
        "aud": AUDIENCE,
        "sub": "user-1",
        "azp": "client-1",
        "scope": "openid profile",
        "iat": now,
        "exp": now + 300,
    }
    for name, value in overrides.items():
        if value is None:
            claims.pop(name, None)
        else:
            claims[name] = value
    return claims


def _sign(
    claims: dict[str, Any],
    key: Ed25519PrivateKey = SIGNING_KEY,
    typ: str | None = "at+jwt",
) -> str:
    headers: dict[str, Any] = {"kid": KID, "typ": typ}
    return jwt.encode(claims, key, algorithm="EdDSA", headers=headers)


def _closed_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        port: int = probe.getsockname()[1]
    return port


# bearer_token


def test_bearer_token_extracts_the_token() -> None:
    assert bearer_token("Bearer abc.def.ghi") == "abc.def.ghi"


@pytest.mark.parametrize("scheme", ["bearer", "BEARER", "BeArEr"])
def test_bearer_scheme_is_case_insensitive(scheme: str) -> None:
    assert bearer_token(f"{scheme} tok123") == "tok123"


def test_bearer_token_ignores_surrounding_whitespace() -> None:
    assert bearer_token("   Bearer tok123   ") == "tok123"


@pytest.mark.parametrize(
    "header",
    [None, "", "   ", "Basic dXNlcjpwYXNz", "Bearer ", "Bearer", "Bearer two parts", "tok123"],
)
def test_bearer_token_refuses_anything_else(header: str | None) -> None:
    assert bearer_token(header) is None


# TokenVerifier: acceptance


def test_accepts_a_user_token(verifier: TokenVerifier, issuer: str) -> None:
    token = verifier.verify(_sign(_claims(issuer)))
    assert token == AccessToken(
        subject="user-1",
        client_id="client-1",
        scopes=("openid", "profile"),
        machine=False,
        superuser=False,
    )


@pytest.mark.parametrize("typ", ["at+jwt", "application/at+jwt", "AT+JWT", "Application/At+Jwt"])
def test_accepts_access_token_typ_variants(verifier: TokenVerifier, issuer: str, typ: str) -> None:
    assert verifier.verify(_sign(_claims(issuer), typ=typ)) is not None


def test_fetches_keys_from_an_explicit_jwks_url(origin: str) -> None:
    issuer = "https://issuer.example/api/auth"
    verifier = TokenVerifier(issuer, AUDIENCE, jwks_url=f"{origin}/elsewhere/keys")
    token = verifier.verify(_sign(_claims(issuer)))
    assert token is not None
    assert token.subject == "user-1"


def test_client_id_falls_back_to_client_id_claim(verifier: TokenVerifier, issuer: str) -> None:
    token = verifier.verify(_sign(_claims(issuer, azp=None, client_id="client-2")))
    assert token is not None
    assert token.client_id == "client-2"


def test_azp_wins_over_client_id_claim(verifier: TokenVerifier, issuer: str) -> None:
    token = verifier.verify(_sign(_claims(issuer, azp="client-a", client_id="client-b")))
    assert token is not None
    assert token.client_id == "client-a"


# TokenVerifier: superuser and machine


def test_user_token_is_superuser_when_claim_is_true(verifier: TokenVerifier, issuer: str) -> None:
    token = verifier.verify(_sign(_claims(issuer, superuser=True)))
    assert token is not None
    assert token.machine is False
    assert token.superuser is True


def test_user_token_superuser_string_true_is_not_superuser(
    verifier: TokenVerifier, issuer: str
) -> None:
    token = verifier.verify(_sign(_claims(issuer, superuser="true")))
    assert token is not None
    assert token.superuser is False


def test_user_token_superuser_scope_alone_is_not_superuser(
    verifier: TokenVerifier, issuer: str
) -> None:
    token = verifier.verify(_sign(_claims(issuer, scope="openid superuser")))
    assert token is not None
    assert token.machine is False
    assert token.superuser is False


def test_machine_token_with_superuser_scope_is_superuser(
    verifier: TokenVerifier, issuer: str
) -> None:
    claims = _claims(issuer, sub="svc-1", azp="svc-1", scope="read superuser")
    token = verifier.verify(_sign(claims))
    assert token == AccessToken(
        subject="svc-1",
        client_id="svc-1",
        scopes=("read", "superuser"),
        machine=True,
        superuser=True,
    )


def test_machine_token_is_detected_through_client_id_claim(
    verifier: TokenVerifier, issuer: str
) -> None:
    claims = _claims(issuer, sub="svc-2", azp=None, client_id="svc-2", scope="superuser")
    token = verifier.verify(_sign(claims))
    assert token is not None
    assert token.machine is True
    assert token.superuser is True


def test_machine_token_superuser_claim_without_scope_is_not_superuser(
    verifier: TokenVerifier, issuer: str
) -> None:
    claims = _claims(issuer, sub="svc-1", azp="svc-1", scope="read", superuser=True)
    token = verifier.verify(_sign(claims))
    assert token is not None
    assert token.machine is True
    assert token.superuser is False


@pytest.mark.parametrize("scope", ["superusers", "read superuser.read", "notsuperuser"])
def test_machine_superuser_scope_must_match_a_whole_word(
    verifier: TokenVerifier, issuer: str, scope: str
) -> None:
    claims = _claims(issuer, sub="svc-1", azp="svc-1", scope=scope)
    token = verifier.verify(_sign(claims))
    assert token is not None
    assert token.superuser is False


# TokenVerifier: rejection


@pytest.mark.parametrize("typ", ["JWT", "jwt", None, "at+jwt+extra", "application/jwt"])
def test_refuses_tokens_without_access_token_typ(
    verifier: TokenVerifier, issuer: str, typ: str | None
) -> None:
    assert verifier.verify(_sign(_claims(issuer), typ=typ)) is None


def test_refuses_expired_token(verifier: TokenVerifier, issuer: str) -> None:
    now = int(time.time())
    claims = _claims(issuer, iat=now - 3600, exp=now - 600)
    assert verifier.verify(_sign(claims)) is None


def test_refuses_wrong_audience(verifier: TokenVerifier, issuer: str) -> None:
    assert verifier.verify(_sign(_claims(issuer, aud="https://denizlg24.com"))) is None


def test_refuses_wrong_issuer(verifier: TokenVerifier, issuer: str) -> None:
    assert verifier.verify(_sign(_claims(issuer, iss="https://evil.example/api/auth"))) is None


def test_refuses_token_without_exp(verifier: TokenVerifier, issuer: str) -> None:
    assert verifier.verify(_sign(_claims(issuer, exp=None))) is None


def test_refuses_token_without_sub(verifier: TokenVerifier, issuer: str) -> None:
    assert verifier.verify(_sign(_claims(issuer, sub=None))) is None


def test_refuses_token_without_any_client_id(verifier: TokenVerifier, issuer: str) -> None:
    assert verifier.verify(_sign(_claims(issuer, azp=None, client_id=None))) is None


def test_refuses_token_signed_by_another_key_with_same_kid(
    verifier: TokenVerifier, issuer: str
) -> None:
    assert verifier.verify(_sign(_claims(issuer), key=OTHER_KEY)) is None


def test_refuses_tampered_payload(verifier: TokenVerifier, issuer: str) -> None:
    header, _, signature = _sign(_claims(issuer)).split(".")
    forged = _claims(issuer, sub="someone-else", superuser=True)
    payload = base64.urlsafe_b64encode(json.dumps(forged).encode()).rstrip(b"=").decode()
    assert verifier.verify(f"{header}.{payload}.{signature}") is None


@pytest.mark.parametrize("garbage", ["abc", "a.b.c", "", "...", "Bearer x", "e30.e30.e30"])
def test_refuses_garbage_without_raising(verifier: TokenVerifier, garbage: str) -> None:
    assert verifier.verify(garbage) is None


def test_unreachable_jwks_raises_issuer_unavailable() -> None:
    issuer = "https://issuer.example/api/auth"
    verifier = TokenVerifier(issuer, AUDIENCE, jwks_url=f"http://127.0.0.1:{_closed_port()}/jwks")
    with pytest.raises(IssuerUnavailableError):
        verifier.verify(_sign(_claims(issuer)))


def test_unreachable_default_jwks_url_raises_issuer_unavailable() -> None:
    issuer = f"http://127.0.0.1:{_closed_port()}/api/auth"
    verifier = TokenVerifier(issuer, AUDIENCE)
    with pytest.raises(IssuerUnavailableError):
        verifier.verify(_sign(_claims(issuer)))
