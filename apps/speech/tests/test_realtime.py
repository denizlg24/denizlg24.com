import asyncio
import base64
import json
import logging
import math
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

import httpx
import numpy as np
import pytest
from pydantic import ValidationError

from speech import realtime
from speech.realtime import (
    AssistantMessage,
    ClientSecretRequest,
    ClientSecrets,
    PendingSession,
    RealtimeSession,
    SpokenChunk,
)

# AssistantMessage


def _message() -> AssistantMessage:
    message = AssistantMessage(id="msg_1")
    message.chunks.append(SpokenChunk(text="Good morning, sir.", samples=100))
    message.chunks.append(SpokenChunk(text="It is raining in Lisbon today.", samples=600))
    return message


FULL = "Good morning, sir. It is raining in Lisbon today."


def test_text_joins_chunks_with_single_spaces() -> None:
    assert _message().text == FULL


def test_empty_message_has_empty_text() -> None:
    assert AssistantMessage(id="msg_0").text == ""


@pytest.mark.parametrize(
    ("played", "heard"),
    [
        (0, ""),
        # first chunk: floor(3 * 33 / 100) = 0 words
        (33, ""),
        # first chunk: floor(3 * 50 / 100) = 1 word
        (50, "Good…"),
        # first chunk: floor(3 * 99 / 100) = 2 words
        (99, "Good morning,…"),
        # first chunk complete, second chunk not started
        (100, "Good morning, sir."),
        # second chunk: floor(6 * 1 / 600) = 0 words
        (101, "Good morning, sir."),
        # second chunk: floor(6 * 100 / 600) = 1 word
        (200, "Good morning, sir. It…"),
        # second chunk: floor(6 * 300 / 600) = 3 words
        (400, "Good morning, sir. It is raining…"),
        # second chunk: floor(6 * 599 / 600) = 5 words
        (699, "Good morning, sir. It is raining in Lisbon…"),
        (700, FULL),
        (10_000, FULL),
    ],
)
def test_truncate_keeps_what_was_heard(played: int, heard: str) -> None:
    message = _message()
    assert message.truncate(played) == heard


@pytest.mark.parametrize("played", [0, 50, 100, 400, 10_000])
def test_text_after_truncate_is_the_truncated_text(played: int) -> None:
    message = _message()
    heard = message.truncate(played)
    assert message.text == heard


def test_truncate_drops_every_chunk_after_the_interrupted_one() -> None:
    message = _message()
    message.chunks.append(SpokenChunk(text="Take an umbrella.", samples=300))
    assert message.truncate(400) == "Good morning, sir. It is raining…"


# ClientSecretRequest


def _payload(**overrides: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "session": {
            "instructions": "You are Jarvis.",
            "tools": [{"type": "function", "name": "get_weather", "parameters": {}}],
            "voice": "bm_lewis",
            "speed": 1.2,
            "turnDetection": {
                "eagerness": "high",
                "createResponse": False,
                "interruptResponse": False,
            },
        },
        "llm": {"url": "https://denizlg24.com/api/jarvis/voice/turn", "token": "t" * 32},
        "ttlSeconds": 120,
    }
    payload.update(overrides)
    return payload


def _minimal() -> dict[str, Any]:
    return {
        "session": {"instructions": "You are Jarvis.", "tools": []},
        "llm": {"url": "https://denizlg24.com/api/jarvis/voice/turn", "token": "t" * 16},
    }


def test_request_reads_camel_case_fields() -> None:
    request = ClientSecretRequest.model_validate(_payload())
    assert request.ttl_seconds == 120
    assert request.session.instructions == "You are Jarvis."
    assert request.session.voice == "bm_lewis"
    assert request.session.speed == 1.2
    assert request.session.tools == [{"type": "function", "name": "get_weather", "parameters": {}}]
    assert request.session.turn_detection.eagerness == "high"
    assert request.session.turn_detection.create_response is False
    assert request.session.turn_detection.interrupt_response is False
    assert request.llm.url == "https://denizlg24.com/api/jarvis/voice/turn"
    assert request.llm.token == "t" * 32


def test_request_defaults() -> None:
    request = ClientSecretRequest.model_validate(_minimal())
    assert request.ttl_seconds == 300
    assert request.session.voice == "bm_george"
    assert request.session.speed == 1.0
    assert request.session.turn_detection.eagerness == "auto"
    assert request.session.turn_detection.create_response is True
    assert request.session.turn_detection.interrupt_response is True


def test_turn_detection_flags_default_when_only_eagerness_is_sent() -> None:
    payload = _minimal()
    payload["session"]["turnDetection"] = {"eagerness": "low"}
    detection = ClientSecretRequest.model_validate(payload).session.turn_detection
    assert detection.eagerness == "low"
    assert detection.create_response is True
    assert detection.interrupt_response is True


@pytest.mark.parametrize("eagerness", ["low", "medium", "high", "auto"])
def test_accepts_each_eagerness(eagerness: str) -> None:
    payload = _minimal()
    payload["session"]["turnDetection"] = {"eagerness": eagerness}
    request = ClientSecretRequest.model_validate(payload)
    assert request.session.turn_detection.eagerness == eagerness


@pytest.mark.parametrize("ttl", [10, 900])
def test_accepts_ttl_at_bounds(ttl: int) -> None:
    assert ClientSecretRequest.model_validate(_payload(ttlSeconds=ttl)).ttl_seconds == ttl


@pytest.mark.parametrize("ttl", [9, 901, 0, -1])
def test_rejects_ttl_outside_bounds(ttl: int) -> None:
    with pytest.raises(ValidationError):
        ClientSecretRequest.model_validate(_payload(ttlSeconds=ttl))


@pytest.mark.parametrize("url", ["http://localhost:3000/turn", "https://denizlg24.com/turn"])
def test_accepts_http_and_https_llm_urls(url: str) -> None:
    payload = _payload(llm={"url": url, "token": "t" * 16})
    assert ClientSecretRequest.model_validate(payload).llm.url == url


@pytest.mark.parametrize(
    "url", ["ftp://denizlg24.com/turn", "denizlg24.com/turn", "", "ws://denizlg24.com/turn"]
)
def test_rejects_non_http_llm_urls(url: str) -> None:
    with pytest.raises(ValidationError):
        ClientSecretRequest.model_validate(_payload(llm={"url": url, "token": "t" * 32}))


def test_accepts_llm_token_of_16_chars() -> None:
    payload = _payload(llm={"url": "https://denizlg24.com/turn", "token": "t" * 16})
    assert ClientSecretRequest.model_validate(payload).llm.token == "t" * 16


def test_rejects_llm_token_shorter_than_16() -> None:
    with pytest.raises(ValidationError):
        ClientSecretRequest.model_validate(
            _payload(llm={"url": "https://denizlg24.com/turn", "token": "t" * 15})
        )


@pytest.mark.parametrize("eagerness", ["none", "HIGH", "", "very high"])
def test_rejects_unknown_eagerness(eagerness: str) -> None:
    payload = _minimal()
    payload["session"]["turnDetection"] = {"eagerness": eagerness}
    with pytest.raises(ValidationError):
        ClientSecretRequest.model_validate(payload)


@pytest.mark.parametrize("speed", [0.5, 2.0])
def test_accepts_speed_at_bounds(speed: float) -> None:
    payload = _minimal()
    payload["session"]["speed"] = speed
    assert ClientSecretRequest.model_validate(payload).session.speed == speed


@pytest.mark.parametrize("speed", [0.49, 2.01, 0.0, -1.0])
def test_rejects_speed_outside_bounds(speed: float) -> None:
    payload = _minimal()
    payload["session"]["speed"] = speed
    with pytest.raises(ValidationError):
        ClientSecretRequest.model_validate(payload)


# ClientSecrets


class _Clock:
    def __init__(self, now: float) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> _Clock:
    fake = _Clock(1_800_000_000.0)
    monkeypatch.setattr(realtime.time, "time", fake)
    return fake


def _request(ttl: int = 300) -> ClientSecretRequest:
    return ClientSecretRequest.model_validate(_payload(ttlSeconds=ttl))


def test_minted_secret_is_redeemable_once(clock: _Clock) -> None:
    secrets = ClientSecrets()
    value, _ = secrets.mint(_request())
    assert secrets.redeem(value) is not None
    assert secrets.redeem(value) is None


def test_unknown_secret_is_not_redeemable(clock: _Clock) -> None:
    secrets = ClientSecrets()
    secrets.mint(_request())
    assert secrets.redeem("ss_unknown") is None
    assert secrets.redeem("") is None


def test_secret_from_another_store_is_not_redeemable(clock: _Clock) -> None:
    value, _ = ClientSecrets().mint(_request())
    assert ClientSecrets().redeem(value) is None


def test_secret_values_are_prefixed_and_unique(clock: _Clock) -> None:
    secrets = ClientSecrets()
    values = [secrets.mint(_request())[0] for _ in range(200)]
    assert all(value.startswith("ss_") for value in values)
    assert len(set(values)) == len(values)
    assert all(len(value) > len("ss_") for value in values)


def test_secret_expires_ttl_seconds_after_minting(clock: _Clock) -> None:
    secrets = ClientSecrets()
    _, expires_at = secrets.mint(_request(ttl=60))
    assert expires_at == pytest.approx(clock.now + 60)


def test_secret_is_redeemable_before_ttl_elapses(clock: _Clock) -> None:
    secrets = ClientSecrets()
    value, _ = secrets.mint(_request(ttl=60))
    clock.now += 59
    assert secrets.redeem(value) is not None


def test_expired_secret_is_not_redeemable(clock: _Clock) -> None:
    secrets = ClientSecrets()
    value, _ = secrets.mint(_request(ttl=60))
    clock.now += 61
    assert secrets.redeem(value) is None


def test_expiry_of_one_secret_does_not_affect_another(clock: _Clock) -> None:
    secrets = ClientSecrets()
    short, _ = secrets.mint(_request(ttl=10))
    long, _ = secrets.mint(_request(ttl=900))
    clock.now += 100
    assert secrets.redeem(short) is None
    assert secrets.redeem(long) is not None


def test_redeemed_session_carries_config_and_llm(clock: _Clock) -> None:
    secrets = ClientSecrets()
    request = _request()
    value, _ = secrets.mint(request)
    pending = secrets.redeem(value)
    assert pending is not None
    assert pending.config == request.session
    assert pending.llm == request.llm
    assert pending.config.voice == "bm_lewis"
    assert pending.config.turn_detection.eagerness == "high"
    assert pending.llm.token == "t" * 32


def test_each_secret_redeems_to_its_own_request(clock: _Clock) -> None:
    secrets = ClientSecrets()
    first = ClientSecretRequest.model_validate(_minimal())
    second = _request()
    first_value, _ = secrets.mint(first)
    second_value, _ = secrets.mint(second)
    second_pending = secrets.redeem(second_value)
    first_pending = secrets.redeem(first_value)
    assert first_pending is not None
    assert second_pending is not None
    assert first_pending.config == first.session
    assert second_pending.config == second.session


# RealtimeSession: end-of-session summary log

SUMMARY_PREFIX = "session ended by "
WIRE_RATE_HZ = 24_000


class _FakeVadStream:
    def __init__(self, probability: Callable[[np.ndarray], float]) -> None:
        self._probability = probability

    def push(self, frame: np.ndarray) -> float:
        return self._probability(frame)


class _FakeVad:
    def __init__(self, probability: Callable[[np.ndarray], float]) -> None:
        self._probability = probability

    def stream(self) -> _FakeVadStream:
        return _FakeVadStream(self._probability)

    def probabilities(self, samples: np.ndarray) -> np.ndarray:
        frames = max(1, len(samples) // 512)
        return np.array(
            [self._probability(samples[i * 512 : (i + 1) * 512]) for i in range(frames)],
            dtype=np.float32,
        )


class _FakeTurnDetector:
    def complete_probability(self, samples: np.ndarray) -> float:
        return 1.0


class _FakeTranscript:
    def push(self, samples: np.ndarray) -> str:
        return ""

    def finish(self) -> str:
        return ""


class _FakeRecognizer:
    def start(self) -> _FakeTranscript:
        return _FakeTranscript()


class _FakeSynthesizer:
    def synthesize(
        self, text: str, voice: str = "bm_george", speed: float = 1.0, live: bool = False
    ) -> np.ndarray:
        return np.zeros(2400, dtype=np.float32)


@dataclass
class _FakeEngines:
    vad: _FakeVad
    turn: _FakeTurnDetector = field(default_factory=_FakeTurnDetector)
    streaming: _FakeRecognizer = field(default_factory=_FakeRecognizer)
    files: None = None
    tts: _FakeSynthesizer = field(default_factory=_FakeSynthesizer)


def _silent_vad() -> _FakeVad:
    return _FakeVad(lambda frame: 0.0)


def _pending(create_response: bool = True) -> PendingSession:
    payload = _minimal()
    payload["session"]["turnDetection"] = {"createResponse": create_response}
    request = ClientSecretRequest.model_validate(payload)
    return PendingSession(config=request.session, llm=request.llm, expires_at=time.time() + 300)


def _llm_done(request: httpx.Request) -> httpx.Response:
    return httpx.Response(
        200,
        content=(json.dumps({"type": "done"}) + "\n").encode(),
        headers={"content-type": "application/x-ndjson"},
    )


def _append(samples: np.ndarray) -> str:
    pcm = np.clip(np.round(samples), -32768, 32767).astype("<i2").tobytes()
    return json.dumps(
        {"type": "input_audio_buffer.append", "audio": base64.b64encode(pcm).decode()}
    )


def _silence(seconds: float) -> np.ndarray:
    return np.zeros(round(WIRE_RATE_HZ * seconds))


def _sine(seconds: float, amplitude: float, hz: float = 1000.0) -> np.ndarray:
    n = np.arange(round(WIRE_RATE_HZ * seconds))
    return amplitude * np.sin(2 * np.pi * hz * n / WIRE_RATE_HZ)


Step = str | float


def _script(steps: list[Step], linger: float = 0.2) -> Callable[[], Awaitable[str | None]]:
    """Each str is a client frame, each float a pause; then the client goes after `linger`."""
    queue = list(steps)

    async def receive() -> str | None:
        while queue:
            step = queue.pop(0)
            if isinstance(step, float):
                await asyncio.sleep(step)
                continue
            return step
        await asyncio.sleep(linger)
        return None

    return receive


async def _run(
    receive: Callable[[], Awaitable[str | None]],
    engines: _FakeEngines | None = None,
    pending: PendingSession | None = None,
) -> list[str]:
    sent: list[str] = []

    async def send_text(text: str) -> None:
        sent.append(text)

    async with httpx.AsyncClient(transport=httpx.MockTransport(_llm_done)) as http:
        session = RealtimeSession(
            engines or _FakeEngines(vad=_silent_vad()), pending or _pending(), http, send_text
        )
        await asyncio.wait_for(session.run(receive), timeout=10)
    return sent


@pytest.fixture
def realtime_log(caplog: pytest.LogCaptureFixture) -> pytest.LogCaptureFixture:
    caplog.set_level(logging.INFO, logger="speech.realtime")
    return caplog


def _summaries(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [
        record.getMessage()
        for record in caplog.records
        if record.name == "speech.realtime"
        and record.levelno == logging.INFO
        and record.getMessage().startswith(SUMMARY_PREFIX)
    ]


def _summary(caplog: pytest.LogCaptureFixture) -> str:
    summaries = _summaries(caplog)
    assert len(summaries) == 1, summaries
    return summaries[0]


def _field(summary: str, pattern: str) -> str:
    match = re.search(pattern, summary)
    assert match is not None, f"{pattern!r} not in {summary!r}"
    return match.group(1)


def _audio_seconds(summary: str) -> float:
    return float(_field(summary, r"\baudio (\d+\.\d)s\b"))


def _peak(summary: str) -> str:
    return _field(summary, r"\bpeak (-inf|-?\d+\.\d) dBFS\b")


def _vad_max(summary: str) -> str:
    return _field(summary, r"\bvad max (\d+\.\d\d)\b")


def _events(summary: str) -> str:
    return _field(summary, r"\bevents \[([^\]]*)\]")


async def test_logs_one_summary_when_the_client_disconnects(
    realtime_log: pytest.LogCaptureFixture,
) -> None:
    await _run(_script([], linger=0.0))
    summary = _summary(realtime_log)
    assert re.match(r"session ended by client after \d+(\.\d+)?s:", summary), summary


async def test_summary_fields_appear_in_the_specified_order(
    realtime_log: pytest.LogCaptureFixture,
) -> None:
    await _run(_script([], linger=0.0))
    summary = _summary(realtime_log)
    order = [
        r"session ended by client after \d+(\.\d+)?s:",
        r"audio 0\.0s",
        r"peak -inf dBFS",
        r"vad max 0\.00",
        r"turns 0 \(empty 0\)",
        r"responses 0",
        r"events \[\]",
    ]
    assert re.search(".*?".join(order), summary), summary


async def test_session_without_input_reports_no_audio_and_no_events(
    realtime_log: pytest.LogCaptureFixture,
) -> None:
    await _run(_script([], linger=0.0))
    summary = _summary(realtime_log)
    assert _audio_seconds(summary) == 0.0
    assert _peak(summary) == "-inf"
    assert _vad_max(summary) == "0.00"
    assert re.search(r"\bturns 0 \(empty 0\)", summary), summary
    assert re.search(r"\bresponses 0\b", summary), summary
    assert _events(summary) == ""


async def test_counts_each_client_event_type_sorted_by_name(
    realtime_log: pytest.LogCaptureFixture,
) -> None:
    appends = [_append(_silence(0.1)) for _ in range(10)]
    # "aaa.unknown" sorts before "input_audio_buffer.append" but is sent last
    await _run(_script([*appends, json.dumps({"type": "aaa.unknown"})]))
    summary = _summary(realtime_log)
    assert _events(summary) == "aaa.unknown=1,input_audio_buffer.append=10"


async def test_reports_seconds_of_microphone_audio_received(
    realtime_log: pytest.LogCaptureFixture,
) -> None:
    # 10 x 0.1 s of 24 kHz audio = 1.0 s
    await _run(_script([_append(_silence(0.1)) for _ in range(10)]))
    summary = _summary(realtime_log)
    assert _audio_seconds(summary) == pytest.approx(1.0, abs=0.05)


async def test_audio_seconds_accumulate_across_uneven_appends(
    realtime_log: pytest.LogCaptureFixture,
) -> None:
    # 0.5 + 1.25 + 0.75 = 2.5 s
    seconds = [0.5, 1.25, 0.75]
    await _run(_script([_append(_silence(s)) for s in seconds]))
    summary = _summary(realtime_log)
    assert _audio_seconds(summary) == pytest.approx(2.5, abs=0.05)


async def test_peak_reports_loudest_sample_in_dbfs(
    realtime_log: pytest.LogCaptureFixture,
) -> None:
    # sine peaking at 16384/32768 = 0.5 full scale -> 20*log10(0.5) = -6.02 dBFS
    await _run(_script([_append(_sine(0.5, 16384.0))]))
    peak = _peak(_summary(realtime_log))
    assert peak != "-inf"
    assert float(peak) == pytest.approx(20 * math.log10(0.5), abs=0.1)


async def test_peak_tracks_the_loudest_append_not_the_last(
    realtime_log: pytest.LogCaptureFixture,
) -> None:
    # loudest is 0.5 full scale (-6.0 dBFS); the later quieter 0.1 (-20.0 dBFS) must not win
    await _run(_script([_append(_sine(0.5, 16384.0)), _append(_sine(0.5, 3276.8))]))
    peak = _peak(_summary(realtime_log))
    assert float(peak) == pytest.approx(20 * math.log10(0.5), abs=0.1)


async def test_vad_max_reports_highest_probability_with_two_decimals(
    realtime_log: pytest.LogCaptureFixture,
) -> None:
    engines = _FakeEngines(vad=_FakeVad(lambda frame: 0.37))
    await _run(_script([_append(_sine(0.5, 16384.0))]), engines=engines)
    assert _vad_max(_summary(realtime_log)) == "0.37"


async def test_response_create_with_nothing_in_flight_counts_a_response(
    realtime_log: pytest.LogCaptureFixture,
) -> None:
    await _run(_script([json.dumps({"type": "response.create"})], linger=0.3))
    summary = _summary(realtime_log)
    assert re.search(r"\bresponses 1\b", summary), summary
    assert _events(summary) == "response.create=1"


async def test_turn_with_empty_transcript_is_counted_as_empty(
    realtime_log: pytest.LogCaptureFixture,
) -> None:
    # VAD hears speech in loud frames only; 1 s of speech then 2 s of silence,
    # Smart Turn always says complete and the transcript is always empty.
    engines = _FakeEngines(vad=_FakeVad(lambda frame: 1.0 if np.max(np.abs(frame)) > 0.1 else 0.0))
    speech = [_append(_sine(0.1, 16384.0)) for _ in range(10)]
    silence = [_append(_silence(0.1)) for _ in range(20)]
    steps: list[Step] = []
    for frame in [*speech, *silence]:
        steps.extend([frame, 0.01])
    await _run(_script(steps, linger=1.0), engines=engines, pending=_pending(create_response=False))
    summary = _summary(realtime_log)
    assert re.search(r"\bturns 1 \(empty 1\)", summary), summary


async def test_reader_failure_is_reported_as_the_cause(
    realtime_log: pytest.LogCaptureFixture,
) -> None:
    async def receive() -> str | None:
        raise RuntimeError("socket broke")

    await _run(receive)
    summary = _summary(realtime_log)
    assert re.match(r"session ended by reader error RuntimeError after \d+(\.\d+)?s:", summary), (
        summary
    )


async def test_reader_failure_logs_an_error_with_the_exception(
    realtime_log: pytest.LogCaptureFixture,
) -> None:
    async def receive() -> str | None:
        raise RuntimeError("socket broke")

    await _run(receive)
    errors = [
        record
        for record in realtime_log.records
        if record.name == "speech.realtime"
        and record.levelno == logging.ERROR
        and record.getMessage() == "realtime reader failed"
    ]
    assert len(errors) == 1
    exc_info = errors[0].exc_info
    assert exc_info is not None
    assert exc_info[0] is RuntimeError


async def test_reader_failure_after_events_still_counts_them(
    realtime_log: pytest.LogCaptureFixture,
) -> None:
    frames = [_append(_silence(0.1)) for _ in range(3)]

    async def receive() -> str | None:
        if frames:
            return frames.pop(0)
        raise RuntimeError("socket broke")

    await _run(receive)
    summary = _summary(realtime_log)
    assert summary.startswith("session ended by reader error RuntimeError")
    assert _events(summary) == "input_audio_buffer.append=3"
    assert _audio_seconds(summary) == pytest.approx(0.3, abs=0.05)
