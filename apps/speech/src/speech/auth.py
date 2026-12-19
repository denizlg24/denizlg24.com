"""The deniz auth gate: the same acceptance rule as `@repo/cloud-auth-client/resource`.

A token is accepted when it is an `at+jwt` signed by the issuer's JWKS, minted
for this resource, and a superuser token (`superuser: true` on a user token,
the `superuser` scope on a machine token).
"""

from dataclasses import dataclass

import jwt

SUPERUSER = "superuser"
# Cloudflare's bot check answers Python's default User-Agent with 403 (error 1010).
USER_AGENT = "deniz-speech/1.0"
ACCESS_TOKEN_TYPES = {"at+jwt", "application/at+jwt"}


class IssuerUnavailableError(Exception):
    """The JWKS could not be fetched: an outage, answered 5xx rather than 401."""


@dataclass(frozen=True)
class AccessToken:
    subject: str
    client_id: str
    scopes: tuple[str, ...]
    machine: bool
    superuser: bool


class TokenVerifier:
    def __init__(self, issuer: str, audience: str, jwks_url: str | None = None) -> None:
        self._issuer = issuer
        self._audience = audience
        self._jwks = jwt.PyJWKClient(
            jwks_url or f"{issuer}/jwks",
            cache_keys=True,
            lifespan=600,
            headers={"User-Agent": USER_AGENT},
        )

    def verify(self, token: str) -> AccessToken | None:
        try:
            header = jwt.get_unverified_header(token)
        except jwt.InvalidTokenError:
            return None
        if str(header.get("typ", "")).lower() not in ACCESS_TOKEN_TYPES:
            return None
        try:
            key = self._jwks.get_signing_key_from_jwt(token)
        except jwt.PyJWKClientConnectionError as error:
            raise IssuerUnavailableError(str(error)) from error
        except (jwt.PyJWKClientError, jwt.InvalidTokenError):
            return None
        try:
            claims = jwt.decode(
                token,
                key.key,
                algorithms=["EdDSA", "ES256", "RS256"],
                audience=self._audience,
                issuer=self._issuer,
                options={"require": ["exp", "sub"]},
            )
        except jwt.InvalidTokenError:
            return None
        client_id = claims.get("azp") or claims.get("client_id")
        subject = claims.get("sub")
        if not isinstance(client_id, str) or not isinstance(subject, str):
            return None
        raw_scope = claims.get("scope")
        scopes = tuple(raw_scope.split()) if isinstance(raw_scope, str) else ()
        machine = subject == client_id
        superuser = SUPERUSER in scopes if machine else claims.get(SUPERUSER) is True
        return AccessToken(
            subject=subject,
            client_id=client_id,
            scopes=scopes,
            machine=machine,
            superuser=superuser,
        )


def bearer_token(header: str | None) -> str | None:
    if not header:
        return None
    scheme, _, value = header.strip().partition(" ")
    if scheme.lower() != "bearer" or not value.strip() or " " in value.strip():
        return None
    return value.strip()
