from typing import Any

import pytest
from pydantic import ValidationError

from speech import realtime
from speech.realtime import (
    AssistantMessage,
    ClientSecretRequest,
    ClientSecrets,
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
