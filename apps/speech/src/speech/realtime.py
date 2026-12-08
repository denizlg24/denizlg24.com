"""A realtime voice session speaking the subset of OpenAI's Realtime protocol Jarvis uses.

The phone streams 24 kHz PCM16 and receives the same server events it got
from OpenAI, so the native client and its barge-in logic are unchanged. What
runs behind the socket is a cascade:

  Silero VAD → Smart Turn (semantic end of turn) → Nemotron streaming ASR
  → the LLM turn, streamed from web over the AI Gateway → Kokoro, per clause.

Turn detection mirrors `semantic_vad`: a short pause asks Smart Turn whether
the utterance is finished, and eagerness sets both its threshold and how
long an unfinished-sounding pause may last before the turn is taken anyway.
"""

import asyncio
import base64
import binascii
import contextlib
import json
import logging
import secrets
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Any, Literal

import httpx
import numpy as np
from pydantic import BaseModel, ConfigDict, Field

from .audio import ASR_RATE, StreamResampler, b64_pcm16, from_pcm16
from .engines import DEFAULT_VOICE, KOKORO_VOICES, Engines, StreamingTranscript, Vad
from .text import SpeechChunker, speakable

log = logging.getLogger("speech.realtime")

Eagerness = Literal["low", "medium", "high", "auto"]

FRAME_MS = Vad.FRAME * 1000 // ASR_RATE
START_PROBABILITY = 0.5
END_PROBABILITY = 0.35
MIN_SPEECH_MS = 96
# While his phone may still be playing a reply, demand more before calling it speech:
# a cough or leaked echo would otherwise cut Jarvis off.
MIN_SPEECH_MS_WHILE_AUDIBLE = 256
PAUSE_MS = 192
RECHECK_MS = 320
LOUD_FRAME_PEAK = 0.01
PREROLL_SECONDS = 0.4
MAX_TURN_SECONDS = 90
AUDIO_SLICE_SECONDS = 0.25
SESSION_SECONDS = 60 * 60

TURN_POLICY: dict[str, tuple[float, int]] = {
    # eagerness: (Smart Turn probability that ends the turn, longest pause that does not)
    "high": (0.3, 700),
    "medium": (0.5, 1_500),
    "auto": (0.5, 1_500),
    "low": (0.7, 3_000),
}


class TurnDetection(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    eagerness: Eagerness = "auto"
    create_response: bool = Field(default=True, alias="createResponse")
    interrupt_response: bool = Field(default=True, alias="interruptResponse")


class SessionConfig(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    instructions: str = Field(max_length=200_000)
    tools: list[dict[str, Any]] = Field(default_factory=list, max_length=500)
    voice: str = DEFAULT_VOICE
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    turn_detection: TurnDetection = Field(default_factory=TurnDetection, alias="turnDetection")


class LlmEndpoint(BaseModel):
    url: str = Field(pattern=r"^https?://")
    token: str = Field(min_length=16, max_length=4_000)


class ClientSecretRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    session: SessionConfig
    llm: LlmEndpoint
    ttl_seconds: int = Field(default=300, ge=10, le=900, alias="ttlSeconds")


@dataclass
class PendingSession:
    config: SessionConfig
    llm: LlmEndpoint
    expires_at: float


class ClientSecrets:
    """Single-use socket keys. In memory: the service is one container."""

    def __init__(self) -> None:
        self._pending: dict[str, PendingSession] = {}

    def mint(self, request: ClientSecretRequest) -> tuple[str, float]:
        self._sweep()
        value = "ss_" + secrets.token_urlsafe(32)
        expires_at = time.time() + request.ttl_seconds
        self._pending[value] = PendingSession(request.session, request.llm, expires_at)
        return value, expires_at

    def redeem(self, value: str) -> PendingSession | None:
        self._sweep()
        return self._pending.pop(value, None)

    def _sweep(self) -> None:
        now = time.time()
        for key in [k for k, v in self._pending.items() if v.expires_at < now]:
            del self._pending[key]


def _id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_urlsafe(16).replace('-', 'x').replace('_', 'y')}"


@dataclass
class SpokenChunk:
    text: str
    samples: int


@dataclass
class AssistantMessage:
    id: str
    output_index: int = 0
    chunks: list[SpokenChunk] = field(default_factory=list)
    truncated_text: str | None = None

    @property
    def text(self) -> str:
        if self.truncated_text is not None:
            return self.truncated_text
        return " ".join(chunk.text for chunk in self.chunks)

    def truncate(self, played_samples: int) -> str:
        heard: list[str] = []
        remaining = played_samples
        for chunk in self.chunks:
            if remaining >= chunk.samples:
                heard.append(chunk.text)
                remaining -= chunk.samples
                continue
            if remaining > 0 and chunk.samples > 0:
                words = chunk.text.split()
                keep = int(len(words) * remaining / chunk.samples)
                if keep:
                    heard.append(" ".join(words[:keep]) + "…")
            break
        self.truncated_text = " ".join(heard)
        return self.truncated_text


@dataclass
class Response:
    id: str
    message: AssistantMessage | None = None
    outputs: list[dict[str, Any]] = field(default_factory=list)
    finished: bool = False


@dataclass
class SessionStats:
    """One log line per session: whether audio arrived, how loud it was, what the VAD made of it."""

    events: dict[str, int] = field(default_factory=dict)
    audio_seconds: float = 0.0
    peak: float = 0.0
    loud_frames: int = 0
    vad_max: float = 0.0
    turns: int = 0
    empty_turns: int = 0
    responses: int = 0

    def summary(self, seconds: float, ended_by: str) -> str:
        peak_db = 20 * np.log10(self.peak) if self.peak > 0 else float("-inf")
        events = ",".join(f"{kind}={count}" for kind, count in sorted(self.events.items()))
        return (
            f"session ended by {ended_by} after {seconds:.1f}s: "
            f"audio {self.audio_seconds:.1f}s peak {peak_db:.1f} dBFS "
            f"frames>-40dBFS {self.loud_frames} vad max {self.vad_max:.2f} "
            f"turns {self.turns} (empty {self.empty_turns}) responses {self.responses} "
            f"events [{events}]"
        )


class TurnState:
    IDLE = "idle"
    SPEECH = "speech"
    PAUSE = "pause"


class LlmTurnError(Exception):
    pass


class RealtimeSession:
    def __init__(
        self,
        engines: Engines,
        pending: PendingSession,
        http: httpx.AsyncClient,
        send_text,
    ) -> None:
        self._engines = engines
        self._config = pending.config
        self._llm = pending.llm
        self._http = http
        self._send_text = send_text
        self._outbox: asyncio.Queue[str | None] = asyncio.Queue()
        self._tasks: set[asyncio.Task] = set()

        self._resampler = StreamResampler()
        self._vad = engines.vad.stream()
        self._frame_buffer = np.zeros(0, dtype=np.float32)
        self._recent: deque[np.ndarray] = deque()
        self._recent_samples = 0
        self._audio_ms = 0

        self._state = TurnState.IDLE
        self._speech_ms = 0
        self._silence_ms = 0
        self._next_check_ms = PAUSE_MS
        self._turn_generation = 0
        self._pause_epoch = 0
        self._turn_item: str | None = None
        self._turn_start_ms = 0
        self._turn_audio: list[np.ndarray] = []
        self._turn_samples = 0
        self._transcript: StreamingTranscript | None = None
        self._stt_queue: asyncio.Queue[np.ndarray | None] | None = None
        self._stt_task: asyncio.Task | None = None
        self._partial = ""

        self._items: list[dict[str, Any]] = []
        self._messages: dict[str, AssistantMessage] = {}
        self._last_item: str | None = None
        self._response: Response | None = None
        self._response_task: asyncio.Task | None = None
        # A response.create that arrived while one was in flight: answered when it ends.
        self._response_pending = False
        # Something he said is still waiting for an answer: a reply cut off by speech
        # that turned out to be noise, or a turn whose commit was overtaken by a newer one.
        self._owed = False
        self._closing = False
        # Turns commit in capture order: each commit waits for the one before it.
        self._commit_tail: asyncio.Task | None = None
        self._commits_in_flight = 0
        self._audible_until = 0.0
        self._stats = SessionStats()

    # ── lifecycle ────────────────────────────────────────────────────────

    async def run(self, receive) -> None:
        sender = asyncio.create_task(self._sender())
        expiry = asyncio.create_task(asyncio.sleep(SESSION_SECONDS))
        self._send(
            {
                "type": "session.created",
                "session": {
                    "id": _id("sess"),
                    "object": "realtime.session",
                    "model": "deniz-voice",
                    "voice": self._voice,
                    "instructions": self._config.instructions,
                },
            }
        )
        reader = asyncio.create_task(self._read(receive))
        started = time.monotonic()
        ended_by = "cancellation"
        try:
            # The sender too: a send refused after a dropped socket must end the session.
            done, _ = await asyncio.wait(
                {reader, expiry, sender}, return_when=asyncio.FIRST_COMPLETED
            )
            ended_by = self._ended_by(done, reader, expiry)
        finally:
            log.info(self._stats.summary(time.monotonic() - started, ended_by))
            self._closing = True
            for task in (reader, expiry, *self._tasks):
                task.cancel()
            if self._stt_task:
                self._stt_task.cancel()
            self._cancel_response()
            self._outbox.put_nowait(None)
            with contextlib.suppress(Exception):
                await asyncio.wait_for(sender, 2)

    @staticmethod
    def _ended_by(done: set[asyncio.Task], reader: asyncio.Task, expiry: asyncio.Task) -> str:
        for task in done:
            if task.cancelled():
                continue
            error = task.exception()
            if error is not None:
                name = "reader" if task is reader else "sender"
                log.error("realtime %s failed", name, exc_info=error)
                return f"{name} error {type(error).__name__}"
        if expiry in done:
            return "session limit"
        return "client" if reader in done else "send failure"

    async def _read(self, receive) -> None:
        while True:
            message = await receive()
            if message is None:
                return
            try:
                event = json.loads(message)
            except json.JSONDecodeError:
                self._error("invalid_request_error", "Event is not JSON")
                continue
            if isinstance(event, dict):
                kind = str(event.get("type"))
                self._stats.events[kind] = self._stats.events.get(kind, 0) + 1
                await self._handle(event)

    async def _sender(self) -> None:
        while True:
            text = await self._outbox.get()
            if text is None:
                return
            await self._send_text(text)

    def _send(self, event: dict[str, Any]) -> None:
        event.setdefault("event_id", _id("event"))
        self._outbox.put_nowait(json.dumps(event, separators=(",", ":")))

    def _error(self, kind: str, message: str, code: str | None = None) -> None:
        error: dict[str, Any] = {"type": kind, "message": message}
        if code:
            error["code"] = code
        self._send({"type": "error", "error": error})

    def _spawn(self, coroutine) -> asyncio.Task:
        task = asyncio.create_task(coroutine)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task

    @property
    def _voice(self) -> str:
        return self._config.voice if self._config.voice in KOKORO_VOICES else DEFAULT_VOICE

    # ── client events ────────────────────────────────────────────────────

    async def _handle(self, event: dict[str, Any]) -> None:
        kind = event.get("type")
        if kind == "input_audio_buffer.append":
            audio = event.get("audio")
            if isinstance(audio, str):
                self._on_audio(audio)
        elif kind == "response.create":
            self._request_response(interrupt=False)
        elif kind == "response.cancel":
            self._cancel_response()
        elif kind == "conversation.item.create":
            self._on_item(event.get("item"))
        elif kind == "conversation.item.truncate":
            self._on_truncate(event)
        elif kind == "input_audio_buffer.commit":
            if self._state != TurnState.IDLE:
                self._end_turn()
        elif kind == "input_audio_buffer.clear":
            self._abandon_turn()
        elif kind == "session.update":
            self._on_session_update(event.get("session"))

    def _on_session_update(self, session: Any) -> None:
        if not isinstance(session, dict):
            return
        update: dict[str, Any] = {}
        if isinstance(session.get("instructions"), str):
            update["instructions"] = session["instructions"]
        if isinstance(session.get("tools"), list):
            update["tools"] = session["tools"]
        if update:
            self._config = self._config.model_copy(update=update)
        self._send({"type": "session.updated", "session": {"voice": self._voice}})

    def _on_item(self, item: Any) -> None:
        if not isinstance(item, dict):
            return
        item_id = item.get("id") if isinstance(item.get("id"), str) else _id("item")
        kind = item.get("type")
        if kind == "function_call_output":
            call_id, output = item.get("call_id"), item.get("output")
            if not isinstance(call_id, str) or not isinstance(output, str):
                return
            stored = {
                "id": item_id,
                "type": "function_call_output",
                "call_id": call_id,
                "output": output,
            }
        elif kind == "message" and item.get("role") == "user":
            text_parts: list[str] = []
            images: list[str] = []
            for part in item.get("content") or []:
                if not isinstance(part, dict):
                    continue
                if part.get("type") == "input_text" and isinstance(part.get("text"), str):
                    text_parts.append(part["text"])
                elif part.get("type") == "input_image" and isinstance(part.get("image_url"), str):
                    images.append(part["image_url"])
            stored = {
                "id": item_id,
                "type": "message",
                "role": "user",
                "text": "\n".join(text_parts),
                "images": images,
            }
        else:
            return
        self._append_item(stored)

    def _append_item(self, item: dict[str, Any]) -> None:
        position = self._output_position(item)
        if position is None:
            previous = self._last_item
            self._items.append(item)
            self._last_item = item["id"]
        else:
            previous = self._items[position - 1]["id"]
            self._items.insert(position, item)
        self._send(
            {
                "type": "conversation.item.added",
                "previous_item_id": previous,
                "item": {k: v for k, v in item.items() if k != "images"},
            }
        )

    def _output_position(self, item: dict[str, Any]) -> int | None:
        """Where a tool output belongs: right after its call and the calls beside it.

        The phone sends outputs only once the tool has finished, by which time he
        may have spoken again; every provider refuses a result that does not
        follow its call, so it is placed there rather than at the end.
        """
        if item["type"] != "function_call_output":
            return None
        for index, existing in enumerate(self._items):
            if existing["type"] == "function_call" and existing["call_id"] == item["call_id"]:
                position = index + 1
                while position < len(self._items) and self._items[position]["type"] in (
                    "function_call",
                    "function_call_output",
                ):
                    position += 1
                return None if position == len(self._items) else position
        return None

    def _on_truncate(self, event: dict[str, Any]) -> None:
        item_id = event.get("item_id")
        audio_end_ms = event.get("audio_end_ms")
        message = self._messages.get(item_id) if isinstance(item_id, str) else None
        if message is None or not isinstance(audio_end_ms, int | float):
            return
        rate = self._engines.tts.sample_rate
        spoken = message.text
        heard = message.truncate(int(audio_end_ms * rate / 1000))
        current = self._response.message if self._response is not None else None
        # A late truncate of an older reply must not lift the guard on the one now playing.
        if current is None or current is message:
            self._audible_until = 0.0
        self._send(
            {
                "type": "conversation.item.truncated",
                "item_id": message.id,
                "content_index": 0,
                "audio_end_ms": int(audio_end_ms),
            }
        )
        if heard != spoken:
            # The phone keeps its transcript from this event, not from `truncated`.
            self._send(
                {
                    "type": "response.output_audio_transcript.done",
                    "item_id": message.id,
                    "output_index": message.output_index,
                    "content_index": 0,
                    "transcript": heard,
                }
            )

    # ── audio in, turn detection ────────────────────────────────────────

    def _on_audio(self, encoded: str) -> None:
        try:
            raw = base64.b64decode(encoded)
        except (binascii.Error, ValueError):
            return
        samples = self._resampler.push(from_pcm16(raw))
        if len(samples) == 0:
            return
        self._stats.audio_seconds += len(samples) / ASR_RATE
        self._stats.peak = max(self._stats.peak, float(np.max(np.abs(samples))))
        self._remember(samples)
        if self._state != TurnState.IDLE:
            self._feed_turn(samples)
        self._frame_buffer = np.concatenate([self._frame_buffer, samples])
        while len(self._frame_buffer) >= Vad.FRAME:
            frame = self._frame_buffer[: Vad.FRAME]
            self._frame_buffer = self._frame_buffer[Vad.FRAME :]
            self._audio_ms += FRAME_MS
            if float(np.max(np.abs(frame))) > LOUD_FRAME_PEAK:
                self._stats.loud_frames += 1
            probability = self._vad.push(frame)
            self._stats.vad_max = max(self._stats.vad_max, probability)
            self._on_frame(probability)

    def _remember(self, samples: np.ndarray) -> None:
        self._recent.append(samples)
        self._recent_samples += len(samples)
        limit = int(PREROLL_SECONDS * ASR_RATE)
        while self._recent and self._recent_samples - len(self._recent[0]) >= limit:
            self._recent_samples -= len(self._recent.popleft())

    def _on_frame(self, probability: float) -> None:
        eagerness = self._config.turn_detection.eagerness
        threshold, max_pause = TURN_POLICY.get(eagerness, TURN_POLICY["auto"])
        if self._state == TurnState.IDLE:
            if probability >= START_PROBABILITY:
                self._speech_ms += FRAME_MS
            else:
                self._speech_ms = 0
            audible = time.monotonic() < self._audible_until
            needed = MIN_SPEECH_MS_WHILE_AUDIBLE if audible else MIN_SPEECH_MS
            if self._speech_ms >= needed:
                self._start_turn()
            return

        if probability >= START_PROBABILITY:
            if self._state == TurnState.PAUSE:
                self._pause_epoch += 1
            self._silence_ms = 0
            self._next_check_ms = PAUSE_MS
            self._state = TurnState.SPEECH
        elif probability < END_PROBABILITY:
            self._silence_ms += FRAME_MS

        if self._audio_ms - self._turn_start_ms >= MAX_TURN_SECONDS * 1000:
            self._end_turn()
            return
        if self._silence_ms >= max_pause:
            self._end_turn()
            return
        if self._silence_ms >= self._next_check_ms:
            self._state = TurnState.PAUSE
            self._next_check_ms = self._silence_ms + RECHECK_MS
            self._spawn(self._check_turn(self._turn_generation, self._pause_epoch, threshold))

    async def _check_turn(self, generation: int, epoch: int, threshold: float) -> None:
        audio = np.concatenate(self._turn_audio) if self._turn_audio else np.zeros(0, np.float32)
        probability = await asyncio.to_thread(self._engines.turn.complete_probability, audio)
        # A verdict on a pause he has since talked through says nothing about this one.
        if (
            generation == self._turn_generation
            and epoch == self._pause_epoch
            and self._state == TurnState.PAUSE
            and probability >= threshold
        ):
            self._end_turn()

    def _start_turn(self) -> None:
        self._stats.turns += 1
        self._turn_generation += 1
        self._state = TurnState.SPEECH
        self._silence_ms = 0
        self._next_check_ms = PAUSE_MS
        self._turn_item = _id("item")
        preroll = np.concatenate(list(self._recent)) if self._recent else np.zeros(0, np.float32)
        self._turn_start_ms = max(0, self._audio_ms - len(preroll) * 1000 // ASR_RATE)
        self._turn_audio = [preroll]
        self._turn_samples = len(preroll)
        self._partial = ""
        self._audible_until = 0.0
        self._transcript = self._engines.streaming.start()
        self._stt_queue = asyncio.Queue()
        self._stt_task = asyncio.create_task(
            self._transcribe(self._turn_item, self._transcript, self._stt_queue)
        )
        self._stt_queue.put_nowait(preroll)
        self._send(
            {
                "type": "input_audio_buffer.speech_started",
                "audio_start_ms": self._turn_start_ms,
                "item_id": self._turn_item,
            }
        )
        if self._response is not None and self._config.turn_detection.interrupt_response:
            self._owed = True
            self._cancel_response()

    def _feed_turn(self, samples: np.ndarray) -> None:
        self._turn_audio.append(samples)
        self._turn_samples += len(samples)
        limit = 8 * ASR_RATE
        while len(self._turn_audio) > 1 and self._turn_samples - len(self._turn_audio[0]) > limit:
            self._turn_samples -= len(self._turn_audio.pop(0))
        if self._stt_queue is not None:
            self._stt_queue.put_nowait(samples)

    async def _transcribe(
        self,
        item_id: str,
        transcript: StreamingTranscript,
        queue: asyncio.Queue[np.ndarray | None],
    ) -> str:
        text = ""
        while True:
            chunk = await queue.get()
            batch = [chunk] if chunk is not None else []
            finished = chunk is None
            while not finished and not queue.empty():
                more = queue.get_nowait()
                if more is None:
                    finished = True
                else:
                    batch.append(more)
            if batch:
                text = await asyncio.to_thread(transcript.push, np.concatenate(batch))
                self._emit_partial(item_id, text)
            if finished:
                return (await asyncio.to_thread(transcript.finish)).strip()

    def _emit_partial(self, item_id: str, text: str) -> None:
        if item_id != self._turn_item or not text.startswith(self._partial):
            return
        delta = text[len(self._partial) :]
        if not delta:
            return
        self._partial = text
        self._send(
            {
                "type": "conversation.item.input_audio_transcription.delta",
                "item_id": item_id,
                "content_index": 0,
                "delta": delta,
            }
        )

    def _abandon_turn(self) -> None:
        if self._stt_task:
            self._stt_task.cancel()
        self._reset_turn()

    def _reset_turn(self) -> None:
        self._turn_generation += 1
        self._state = TurnState.IDLE
        self._speech_ms = 0
        self._silence_ms = 0
        self._turn_item = None
        self._turn_audio = []
        self._turn_samples = 0
        self._transcript = None
        self._stt_queue = None
        self._stt_task = None

    def _end_turn(self) -> None:
        item_id = self._turn_item
        stt_task, queue = self._stt_task, self._stt_queue
        end_ms = self._audio_ms
        self._reset_turn()
        if item_id is None or stt_task is None or queue is None:
            return
        queue.put_nowait(None)
        self._commits_in_flight += 1
        self._commit_tail = self._spawn(
            self._commit_turn(item_id, stt_task, end_ms, self._commit_tail)
        )

    async def _commit_turn(
        self,
        item_id: str,
        stt_task: asyncio.Task,
        end_ms: int,
        previous: asyncio.Task | None,
    ) -> None:
        self._send(
            {
                "type": "input_audio_buffer.speech_stopped",
                "audio_end_ms": end_ms,
                "item_id": item_id,
            }
        )
        try:
            await self._settle_commit(item_id, stt_task, previous)
        finally:
            self._commits_in_flight -= 1

    async def _settle_commit(
        self, item_id: str, stt_task: asyncio.Task, previous: asyncio.Task | None
    ) -> None:
        try:
            transcript = await stt_task
        except asyncio.CancelledError:
            return
        except Exception:
            log.exception("transcription failed")
            transcript = ""
        if not transcript:
            self._stats.empty_turns += 1
        if previous is not None:
            # An earlier turn still transcribing goes into history first.
            with contextlib.suppress(Exception, asyncio.CancelledError):
                await asyncio.shield(previous)
        self._send(
            {
                "type": "input_audio_buffer.committed",
                "previous_item_id": self._last_item,
                "item_id": item_id,
            }
        )
        self._append_item(
            {"id": item_id, "type": "message", "role": "user", "text": transcript, "images": []}
        )
        self._send(
            {
                "type": "conversation.item.input_audio_transcription.completed",
                "item_id": item_id,
                "content_index": 0,
                "transcript": transcript,
            }
        )
        if not self._config.turn_detection.create_response:
            return
        if self._state != TurnState.IDLE or self._commits_in_flight > 1:
            # He is speaking again, or a later turn is still committing: that turn answers both.
            if transcript:
                self._owed = True
            return
        if transcript:
            self._request_response(interrupt=self._config.turn_detection.interrupt_response)
            return
        if self._response is not None:
            return
        if self._owed:
            # The speech that cut the reply off was noise: answer what he actually asked.
            self._start_response()
            return
        # Noise, not words: close the loop so the phone stops showing "thinking".
        response = Response(id=_id("resp"), finished=True)
        self._send(
            {"type": "response.created", "response": self._envelope(response, "in_progress")}
        )
        self._send({"type": "response.done", "response": self._envelope(response, "completed")})

    # ── responses ────────────────────────────────────────────────────────

    def _envelope(self, response: Response, status: str) -> dict[str, Any]:
        return {
            "id": response.id,
            "object": "realtime.response",
            "status": status,
            "output": response.outputs,
        }

    def _request_response(self, *, interrupt: bool) -> None:
        """Answer now; or, with one in flight, replace it or answer once it ends."""
        if self._response is None:
            self._start_response()
        elif interrupt:
            self._cancel_response()
            self._start_response()
        # Cancellation never starts a successor, so exactly one reply starts here.
        else:
            self._response_pending = True

    def _start_response(self) -> None:
        if self._closing:
            return
        response = Response(id=_id("resp"))
        self._stats.responses += 1
        self._response = response
        self._response_pending = False
        self._owed = False
        self._send(
            {"type": "response.created", "response": self._envelope(response, "in_progress")}
        )
        task = asyncio.create_task(self._respond(response))
        self._response_task = task
        task.add_done_callback(lambda done: self._response_ended(done, response))

    def _response_ended(self, task: asyncio.Task, response: Response) -> None:
        """Covers a task cancelled before it ever ran, whose body never reaches its own end."""
        if not response.finished:
            self._finish_response(response, "cancelled" if task.cancelled() else "failed")

    def _cancel_response(self) -> None:
        """Synchronous, so no event of the old reply can follow `speech_started`."""
        response, task = self._response, self._response_task
        if response is None or task is None:
            return
        task.cancel()
        self._finish_response(response, "cancelled")

    async def _respond(self, response: Response) -> None:
        chunks: asyncio.Queue[str | None] = asyncio.Queue()
        speaker = asyncio.create_task(self._speak(response, chunks))
        status = "completed"
        try:
            chunker = SpeechChunker()
            async for event in self._llm_turn():
                kind = event.get("type")
                if kind == "text" and isinstance(event.get("text"), str):
                    # Opened on the first word, so the reply sits before its tool calls in history.
                    self._open_message(response)
                    for chunk in chunker.push(event["text"]):
                        chunks.put_nowait(chunk)
                elif kind == "tool-call":
                    self._emit_function_call(response, event)
                elif kind == "error":
                    raise LlmTurnError(str(event.get("message") or "The model failed"))
            for chunk in chunker.flush():
                chunks.put_nowait(chunk)
            chunks.put_nowait(None)
            await speaker
        except asyncio.CancelledError:
            speaker.cancel()
            raise
        except Exception as error:
            log.warning("response failed: %s", error)
            status = "failed"
            speaker.cancel()
            if not response.finished:
                self._error("server_error", str(error) or "Response failed")
        self._finish_response(response, status)

    def _finish_response(self, response: Response, status: str) -> None:
        if response.finished:
            return
        response.finished = True
        message = response.message
        if message is not None:
            transcript = message.text
            self._send(
                {
                    "type": "response.output_audio.done",
                    "response_id": response.id,
                    "item_id": message.id,
                    "output_index": message.output_index,
                    "content_index": 0,
                }
            )
            self._send(
                {
                    "type": "response.output_audio_transcript.done",
                    "response_id": response.id,
                    "item_id": message.id,
                    "output_index": message.output_index,
                    "content_index": 0,
                    "transcript": transcript,
                }
            )
            for output in response.outputs:
                if output["id"] == message.id:
                    output["status"] = "completed" if status == "completed" else "incomplete"
                    output["content"] = [{"type": "output_audio", "transcript": transcript}]
        self._send({"type": "response.done", "response": self._envelope(response, status)})
        if self._response is not response:
            return
        self._response = None
        self._response_task = None
        # Only a reply that ran its course hands over to queued work. A cancelled one was
        # cut off by speech: the turn that did it decides what is answered, once it settles.
        if status == "cancelled":
            return
        settled = self._state == TurnState.IDLE and self._commits_in_flight == 0
        if self._response_pending or (self._owed and settled):
            self._start_response()

    def _emit_function_call(self, response: Response, event: dict[str, Any]) -> None:
        call_id, name = event.get("callId"), event.get("name")
        arguments = event.get("arguments") if isinstance(event.get("arguments"), str) else "{}"
        if not isinstance(call_id, str) or not isinstance(name, str):
            return
        item = {
            "id": _id("item"),
            "type": "function_call",
            "status": "completed",
            "call_id": call_id,
            "name": name,
            "arguments": arguments,
        }
        index = len(response.outputs)
        response.outputs.append(item)
        self._items.append(item)
        self._last_item = item["id"]
        self._send(
            {
                "type": "response.output_item.added",
                "response_id": response.id,
                "output_index": index,
                "item": item,
            }
        )
        self._send(
            {
                "type": "response.function_call_arguments.done",
                "response_id": response.id,
                "item_id": item["id"],
                "output_index": index,
                "call_id": call_id,
                "name": name,
                "arguments": arguments,
            }
        )
        self._send(
            {
                "type": "response.output_item.done",
                "response_id": response.id,
                "output_index": index,
                "item": item,
            }
        )

    def _open_message(self, response: Response) -> AssistantMessage:
        if response.message is not None:
            return response.message
        message = AssistantMessage(id=_id("item"))
        response.message = message
        self._messages[message.id] = message
        output = {
            "id": message.id,
            "type": "message",
            "role": "assistant",
            "status": "in_progress",
            "content": [],
        }
        message.output_index = len(response.outputs)
        response.outputs.append(output)
        self._items.append({"id": message.id, "type": "assistant", "message": message})
        self._last_item = message.id
        self._send(
            {
                "type": "response.output_item.added",
                "response_id": response.id,
                "output_index": message.output_index,
                "item": output,
            }
        )
        self._send(
            {
                "type": "response.content_part.added",
                "response_id": response.id,
                "item_id": message.id,
                "output_index": message.output_index,
                "content_index": 0,
                "part": {"type": "output_audio", "transcript": ""},
            }
        )
        return message

    async def _speak(self, response: Response, chunks: asyncio.Queue[str | None]) -> None:
        tts = self._engines.tts
        rate = tts.sample_rate
        voice, speed = self._voice, self._config.speed
        slice_samples = int(AUDIO_SLICE_SECONDS * rate)
        while True:
            chunk = await chunks.get()
            if chunk is None:
                return
            text = speakable(chunk)
            if not text:
                continue
            samples = await asyncio.to_thread(tts.synthesize, text, voice, speed, True)
            if response.finished:
                return
            message = self._open_message(response)
            message.chunks.append(SpokenChunk(text=text, samples=len(samples)))
            self._send(
                {
                    "type": "response.output_audio_transcript.delta",
                    "response_id": response.id,
                    "item_id": message.id,
                    "output_index": message.output_index,
                    "content_index": 0,
                    "delta": (" " if len(message.chunks) > 1 else "") + text,
                }
            )
            for start in range(0, len(samples), slice_samples):
                piece = samples[start : start + slice_samples]
                self._send(
                    {
                        "type": "response.output_audio.delta",
                        "response_id": response.id,
                        "item_id": message.id,
                        "output_index": message.output_index,
                        "content_index": 0,
                        "delta": b64_pcm16(piece),
                    }
                )
            now = time.monotonic()
            self._audible_until = max(self._audible_until, now) + len(samples) / rate

    # ── the LLM, through web ────────────────────────────────────────────

    def _conversation(self) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        for item in self._items:
            kind = item["type"]
            if kind == "message":
                if not item["text"].strip() and not item["images"]:
                    continue
                entry: dict[str, Any] = {"type": "message", "role": "user", "text": item["text"]}
                if item["images"]:
                    entry["images"] = item["images"]
                items.append(entry)
            elif kind == "assistant":
                text = item["message"].text
                if text.strip():
                    items.append({"type": "message", "role": "assistant", "text": text})
            elif kind == "function_call":
                items.append(
                    {
                        "type": "function_call",
                        "callId": item["call_id"],
                        "name": item["name"],
                        "arguments": item["arguments"],
                    }
                )
            elif kind == "function_call_output":
                items.append(
                    {
                        "type": "function_call_output",
                        "callId": item["call_id"],
                        "output": item["output"],
                    }
                )
        return items

    async def _llm_turn(self):
        payload = {
            "instructions": self._config.instructions,
            "tools": self._config.tools,
            "items": self._conversation(),
        }
        async with self._http.stream(
            "POST",
            self._llm.url,
            json=payload,
            headers={"authorization": f"Bearer {self._llm.token}"},
        ) as reply:
            if reply.status_code != 200:
                body = (await reply.aread()).decode(errors="replace")[:300]
                raise LlmTurnError(f"LLM turn refused (HTTP {reply.status_code}) {body}".strip())
            async for line in reply.aiter_lines():
                if not line.strip():
                    continue
                try:
                    event = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if isinstance(event, dict):
                    yield event
