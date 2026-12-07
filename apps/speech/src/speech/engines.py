"""The resident models. Each engine is loaded once and shared by every request.

ONNX Runtime sessions are safe to run from several threads, so engines that
keep per-call state hand out a fresh state object (`VadStream`,
`StreamingTranscript`) instead of locking. The offline recognizer and the
synthesizer each take a lock: running two at once on six cores only makes
both slower.
"""

import re
import threading
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import onnxruntime as ort
import sherpa_onnx
from transformers import WhisperFeatureExtractor

from .audio import ASR_RATE
from .config import Settings

STREAMING_DIR = "sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-560ms-int8-2026-06-11"
OFFLINE_DIR = "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8"
KOKORO_DIR = "kokoro-multi-lang-v1_0"
SILERO_FILE = "silero_vad_v5.onnx"
SMART_TURN_FILE = "smart-turn-v3.2-cpu.onnx"

STREAMING_MODEL = "deniz/nemotron-3.5-asr-streaming-0.6b"
OFFLINE_MODEL = "deniz/parakeet-tdt-0.6b-v3"
TTS_MODEL = "deniz/kokoro"

# Speaker ids of kokoro-multi-lang-v1_0, English voices only.
KOKORO_VOICES: dict[str, int] = {
    "af_alloy": 0,
    "af_aoede": 1,
    "af_bella": 2,
    "af_heart": 3,
    "af_jessica": 4,
    "af_kore": 5,
    "af_nicole": 6,
    "af_nova": 7,
    "af_river": 8,
    "af_sarah": 9,
    "af_sky": 10,
    "am_adam": 11,
    "am_echo": 12,
    "am_eric": 13,
    "am_fenrir": 14,
    "am_liam": 15,
    "am_michael": 16,
    "am_onyx": 17,
    "am_puck": 18,
    "am_santa": 19,
    "bf_alice": 20,
    "bf_emma": 21,
    "bf_isabella": 22,
    "bf_lily": 23,
    "bm_daniel": 24,
    "bm_fable": 25,
    "bm_george": 26,
    "bm_lewis": 27,
}
DEFAULT_VOICE = "bm_george"


def _session(path: Path, threads: int) -> ort.InferenceSession:
    options = ort.SessionOptions()
    options.intra_op_num_threads = threads
    options.inter_op_num_threads = 1
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    return ort.InferenceSession(str(path), sess_options=options, providers=["CPUExecutionProvider"])


class Vad:
    """Silero VAD v5: speech probability per 32 ms frame at 16 kHz."""

    FRAME = 512
    CONTEXT = 64

    def __init__(self, path: Path) -> None:
        self._session = _session(path, 1)

    def stream(self) -> "VadStream":
        return VadStream(self._session)

    def probabilities(self, samples: np.ndarray) -> np.ndarray:
        stream = self.stream()
        count = len(samples) // self.FRAME
        return np.array(
            [stream.push(samples[i * self.FRAME : (i + 1) * self.FRAME]) for i in range(count)],
            dtype=np.float32,
        )


class VadStream:
    def __init__(self, session: ort.InferenceSession) -> None:
        self._session = session
        self._state = np.zeros((2, 1, 128), dtype=np.float32)
        self._context = np.zeros((1, Vad.CONTEXT), dtype=np.float32)
        self._rate = np.array(ASR_RATE, dtype=np.int64)

    def push(self, frame: np.ndarray) -> float:
        window = np.concatenate([self._context, frame.reshape(1, -1)], axis=1)
        output, self._state = self._session.run(
            None, {"input": window, "state": self._state, "sr": self._rate}
        )
        self._context = window[:, -Vad.CONTEXT :]
        return float(output[0][0])


class TurnDetector:
    """Smart Turn v3: is the speaker done, judged from the last eight seconds of audio."""

    SECONDS = 8

    def __init__(self, path: Path) -> None:
        self._session = _session(path, 1)
        self._features = WhisperFeatureExtractor(chunk_length=self.SECONDS)

    def complete_probability(self, samples: np.ndarray) -> float:
        limit = self.SECONDS * ASR_RATE
        if len(samples) > limit:
            samples = samples[-limit:]
        elif len(samples) < limit:
            samples = np.pad(samples, (limit - len(samples), 0))
        features = self._features(
            samples,
            sampling_rate=ASR_RATE,
            return_tensors="np",
            padding="max_length",
            max_length=limit,
            truncation=True,
            do_normalize=True,
        ).input_features.astype(np.float32)
        output = self._session.run(None, {"input_features": features})
        return float(np.asarray(output[0]).reshape(-1)[0])


class StreamingRecognizer:
    def __init__(self, directory: Path, settings: Settings) -> None:
        self._recognizer = sherpa_onnx.OnlineRecognizer.from_transducer(
            tokens=str(directory / "tokens.txt"),
            encoder=str(directory / "encoder.int8.onnx"),
            decoder=str(directory / "decoder.int8.onnx"),
            joiner=str(directory / "joiner.int8.onnx"),
            num_threads=settings.streaming_threads,
            sample_rate=ASR_RATE,
            feature_dim=128,
            provider=settings.provider,
        )
        self._language = settings.streaming_language
        # Concurrent decodes on one recognizer are not documented as safe; a
        # decode step is tens of milliseconds, so sessions simply take turns.
        self._lock = threading.Lock()

    def start(self) -> "StreamingTranscript":
        stream = self._recognizer.create_stream()
        if self._language and self._language != "auto":
            stream.set_option("language", self._language)
        return StreamingTranscript(self._recognizer, stream, self._lock)


class StreamingTranscript:
    """One utterance, fed from one task."""

    def __init__(
        self, recognizer: sherpa_onnx.OnlineRecognizer, stream, lock: threading.Lock
    ) -> None:
        self._recognizer = recognizer
        self._stream = stream
        self._lock = lock

    def push(self, samples: np.ndarray) -> str:
        with self._lock:
            self._stream.accept_waveform(ASR_RATE, samples)
            while self._recognizer.is_ready(self._stream):
                self._recognizer.decode_stream(self._stream)
            return self._recognizer.get_result(self._stream)

    def finish(self) -> str:
        with self._lock:
            # Enough trailing silence for the last chunk and its right context to decode.
            padding = np.zeros(int(0.8 * ASR_RATE), dtype=np.float32)
            self._stream.accept_waveform(ASR_RATE, padding)
            self._stream.input_finished()
            while self._recognizer.is_ready(self._stream):
                self._recognizer.decode_stream(self._stream)
            return self._recognizer.get_result(self._stream)


@dataclass(frozen=True)
class Transcription:
    text: str
    duration_seconds: float


class FileTranscriber:
    """Parakeet TDT over VAD-cut segments: the model is offline, and a whole file would not fit."""

    MAX_SEGMENT_SECONDS = 25.0
    MIN_SILENCE_FRAMES = 10
    PAD_SECONDS = 0.2

    def __init__(self, directory: Path, vad: Vad, settings: Settings) -> None:
        self._recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
            encoder=str(directory / "encoder.int8.onnx"),
            decoder=str(directory / "decoder.int8.onnx"),
            joiner=str(directory / "joiner.int8.onnx"),
            tokens=str(directory / "tokens.txt"),
            num_threads=settings.offline_threads,
            provider=settings.provider,
            decoding_method="greedy_search",
            model_type="nemo_transducer",
        )
        self._vad = vad
        self._lock = threading.Lock()

    def segments(self, samples: np.ndarray) -> list[tuple[int, int]]:
        probabilities = self._vad.probabilities(samples)
        frame = Vad.FRAME
        speech = probabilities >= 0.4
        spans: list[tuple[int, int]] = []
        start: int | None = None
        silence = 0
        for index, is_speech in enumerate(speech):
            if is_speech:
                if start is None:
                    start = index
                silence = 0
            elif start is not None:
                silence += 1
                if silence >= self.MIN_SILENCE_FRAMES:
                    spans.append((start, index - silence + 1))
                    start = None
                    silence = 0
        if start is not None:
            spans.append((start, len(speech)))

        pad = int(self.PAD_SECONDS * ASR_RATE)
        limit = int(self.MAX_SEGMENT_SECONDS * ASR_RATE)
        merged: list[tuple[int, int]] = []
        for first, last in spans:
            begin = max(0, first * frame - pad)
            end = min(len(samples), last * frame + pad)
            if merged and end - merged[-1][0] <= limit:
                merged[-1] = (merged[-1][0], end)
            else:
                merged.append((begin, end))

        result: list[tuple[int, int]] = []
        for begin, end in merged:
            while end - begin > limit:
                window = probabilities[(begin + limit // 2) // frame : (begin + limit) // frame]
                cut = (
                    begin + limit // 2 + int(np.argmin(window)) * frame
                    if len(window)
                    else begin + limit
                )
                result.append((begin, cut))
                begin = cut
            result.append((begin, end))
        return result

    def transcribe(self, samples: np.ndarray) -> Transcription:
        duration = len(samples) / ASR_RATE
        spans = self.segments(samples)
        if not spans:
            return Transcription(text="", duration_seconds=duration)
        with self._lock:
            streams = []
            for begin, end in spans:
                stream = self._recognizer.create_stream()
                stream.accept_waveform(ASR_RATE, samples[begin:end])
                streams.append(stream)
            self._recognizer.decode_streams(streams)
        text = " ".join(s.result.text.strip() for s in streams if s.result.text.strip())
        return Transcription(text=text, duration_seconds=duration)


class Synthesizer:
    """Kokoro, fed phonemes from misaki — the G2P Kokoro was trained against.

    sherpa-onnx's own lexicon path drops every word its lexicon lacks (names,
    acronyms, most contractions) without a sound, so text is phonemised here:
    misaki's dictionaries first, espeak-ng for the rest, numbers and money
    spelled out. British voices get British pronunciation.
    """

    # Kokoro reads at most 510 tokens per pass; cut phonemes well inside it.
    MAX_PHONEMES = 400

    def __init__(self, directory: Path, settings: Settings) -> None:
        config = sherpa_onnx.OfflineTtsConfig(
            model=sherpa_onnx.OfflineTtsModelConfig(
                kokoro=sherpa_onnx.OfflineTtsKokoroModelConfig(
                    model=str(directory / "model.onnx"),
                    voices=str(directory / "voices.bin"),
                    tokens=str(directory / "tokens.txt"),
                ),
                num_threads=settings.tts_threads,
                provider=settings.provider,
            ),
        )
        # Two instances (~330 MB each): a live reply must never queue behind a
        # page of read-aloud, and one instance runs one synthesis at a time.
        self._live = sherpa_onnx.OfflineTts(config)
        self._batch = sherpa_onnx.OfflineTts(config)
        self.sample_rate = self._live.sample_rate
        self._g2p = {british: _g2p(british) for british in (True, False)}
        self._g2p_lock = threading.Lock()
        self._live_lock = threading.Lock()
        self._batch_lock = threading.Lock()

    def phonemes(self, text: str, voice: str) -> list[str]:
        with self._g2p_lock:
            phonemes, _ = self._g2p[voice.startswith("b")](text)
        return _split_phonemes(phonemes.strip(), self.MAX_PHONEMES)

    def synthesize(
        self,
        text: str,
        voice: str = DEFAULT_VOICE,
        speed: float = 1.0,
        live: bool = False,
    ) -> np.ndarray:
        if voice not in KOKORO_VOICES:
            voice = DEFAULT_VOICE
        pieces = self.phonemes(text, voice)
        if not pieces:
            return np.zeros(0, dtype=np.float32)
        generation = sherpa_onnx.GenerationConfig()
        generation.sid = KOKORO_VOICES[voice]
        generation.speed = speed
        generation.phoneme_codepoints = [[ord(c) for c in piece] for piece in pieces]
        tts, lock = (self._live, self._live_lock) if live else (self._batch, self._batch_lock)
        with lock:
            audio = tts.generate("", generation)
        return np.asarray(audio.samples, dtype=np.float32)


def _g2p(british: bool):
    from misaki import en, espeak

    return en.G2P(trf=False, british=british, fallback=espeak.EspeakFallback(british=british))


_PHONEME_BREAK = re.compile(r"(?<=[.!?;:,])\s+")


def _split_phonemes(phonemes: str, limit: int) -> list[str]:
    if not phonemes:
        return []
    pieces: list[str] = []
    current = ""
    for part in _PHONEME_BREAK.split(phonemes):
        while len(part) > limit:
            cut = part.rfind(" ", 0, limit)
            cut = cut if cut > limit // 2 else limit
            if current:
                pieces.append(current)
                current = ""
            pieces.append(part[:cut].strip())
            part = part[cut:].strip()
        candidate = f"{current} {part}".strip()
        if len(candidate) > limit and current:
            pieces.append(current)
            current = part
        else:
            current = candidate
    if current:
        pieces.append(current)
    return [piece for piece in pieces if piece]


class Engines:
    def __init__(self, settings: Settings) -> None:
        root = settings.models_dir
        self.vad = Vad(root / SILERO_FILE)
        self.turn = TurnDetector(root / SMART_TURN_FILE)
        self.streaming = StreamingRecognizer(root / STREAMING_DIR, settings)
        self.files = FileTranscriber(root / OFFLINE_DIR, self.vad, settings)
        self.tts = Synthesizer(root / KOKORO_DIR, settings)

    def warm_up(self) -> None:
        """First inference pays for graph allocation; pay it before the first caller does."""
        silence = np.zeros(ASR_RATE, dtype=np.float32)
        self.turn.complete_probability(silence)
        transcript = self.streaming.start()
        transcript.push(silence)
        transcript.finish()
        self.tts.synthesize("Ready.", live=True)
        self.tts.synthesize("Ready.")
