import os

import pytest

from speech.config import Settings


@pytest.fixture(autouse=True)
def clean_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in list(os.environ):
        if name.startswith("SPEECH_"):
            monkeypatch.delenv(name)


def test_defaults() -> None:
    settings = Settings()
    assert settings.issuer == "https://api.denizlg24.com/api/auth"
    assert settings.resource == "https://speech.denizlg24.com"
    assert settings.public_url == "https://speech.denizlg24.com"
    assert settings.streaming_language == "en"


def test_default_realtime_url() -> None:
    assert Settings().realtime_url == "wss://speech.denizlg24.com/v1/realtime"


@pytest.mark.parametrize(
    ("public_url", "realtime_url"),
    [
        ("https://host", "wss://host/v1/realtime"),
        ("http://host:1", "ws://host:1/v1/realtime"),
        ("https://host/", "wss://host/v1/realtime"),
        ("http://host:1/", "ws://host:1/v1/realtime"),
        ("https://speech.example.com", "wss://speech.example.com/v1/realtime"),
    ],
)
def test_realtime_url_follows_public_url(
    monkeypatch: pytest.MonkeyPatch, public_url: str, realtime_url: str
) -> None:
    monkeypatch.setenv("SPEECH_PUBLIC_URL", public_url)
    assert Settings().realtime_url == realtime_url


def test_issuer_trailing_slash_is_stripped(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SPEECH_OAUTH_ISSUER", "https://auth.example.com/api/auth/")
    assert Settings().issuer == "https://auth.example.com/api/auth"


def test_issuer_without_trailing_slash_is_kept(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SPEECH_OAUTH_ISSUER", "https://auth.example.com/api/auth")
    assert Settings().issuer == "https://auth.example.com/api/auth"


def test_env_is_read_at_construction(monkeypatch: pytest.MonkeyPatch) -> None:
    before = Settings()
    monkeypatch.setenv("SPEECH_PUBLIC_URL", "http://host:1")
    after = Settings()
    assert before.realtime_url == "wss://speech.denizlg24.com/v1/realtime"
    assert after.realtime_url == "ws://host:1/v1/realtime"
