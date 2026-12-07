import os
from dataclasses import dataclass, field
from pathlib import Path


def _int(name: str, default: int) -> int:
    raw = os.getenv(name, "").strip()
    return int(raw) if raw else default


@dataclass(frozen=True)
class Settings:
    issuer: str = field(
        default_factory=lambda: os.getenv(
            "SPEECH_OAUTH_ISSUER", "https://api.denizlg24.com/api/auth"
        ).rstrip("/")
    )
    resource: str = field(
        default_factory=lambda: os.getenv("SPEECH_OAUTH_RESOURCE", "https://speech.denizlg24.com")
    )
    public_url: str = field(
        default_factory=lambda: os.getenv(
            "SPEECH_PUBLIC_URL", "https://speech.denizlg24.com"
        ).rstrip("/")
    )
    models_dir: Path = field(
        default_factory=lambda: Path(os.getenv("SPEECH_MODELS_DIR", "/models"))
    )
    provider: str = field(default_factory=lambda: os.getenv("SPEECH_PROVIDER", "cpu"))
    # The realtime recognizer is pinned: auto-detection on a two-word reply is a coin toss.
    streaming_language: str = field(
        default_factory=lambda: os.getenv("SPEECH_STREAMING_LANGUAGE", "en")
    )
    streaming_threads: int = field(default_factory=lambda: _int("SPEECH_STREAMING_THREADS", 2))
    offline_threads: int = field(default_factory=lambda: _int("SPEECH_OFFLINE_THREADS", 4))
    tts_threads: int = field(default_factory=lambda: _int("SPEECH_TTS_THREADS", 6))
    max_audio_seconds: int = field(default_factory=lambda: _int("SPEECH_MAX_AUDIO_SECONDS", 3_600))
    max_upload_bytes: int = field(
        default_factory=lambda: _int("SPEECH_MAX_UPLOAD_BYTES", 100 * 1024 * 1024)
    )

    @property
    def realtime_url(self) -> str:
        base = self.public_url
        if base.startswith("https://"):
            base = "wss://" + base.removeprefix("https://")
        elif base.startswith("http://"):
            base = "ws://" + base.removeprefix("http://")
        return f"{base}/v1/realtime"
