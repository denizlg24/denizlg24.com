import asyncio
import base64
import io
import wave

import numpy as np
import soxr

ASR_RATE = 16_000
TTS_RATE = 24_000
WIRE_RATE = 24_000


class AudioDecodeError(Exception):
    pass


async def decode_file(data: bytes, timeout: float = 120.0) -> np.ndarray:
    """Any container ffmpeg reads, as 16 kHz mono float32."""
    process = await asyncio.create_subprocess_exec(
        "ffmpeg",
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        "pipe:0",
        "-ac",
        "1",
        "-ar",
        str(ASR_RATE),
        "-f",
        "f32le",
        "pipe:1",
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout, stderr = await asyncio.wait_for(process.communicate(data), timeout)
    except TimeoutError as error:
        process.kill()
        raise AudioDecodeError("decoding timed out") from error
    if process.returncode != 0:
        raise AudioDecodeError(stderr.decode(errors="replace").strip()[:300] or "decode failed")
    return np.frombuffer(stdout, dtype=np.float32).copy()


async def encode_mp3(samples: np.ndarray, rate: int, timeout: float = 60.0) -> bytes:
    process = await asyncio.create_subprocess_exec(
        "ffmpeg",
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "s16le",
        "-ar",
        str(rate),
        "-ac",
        "1",
        "-i",
        "pipe:0",
        "-codec:a",
        "libmp3lame",
        "-b:a",
        "64k",
        "-f",
        "mp3",
        "pipe:1",
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    stdout, stderr = await asyncio.wait_for(process.communicate(to_pcm16(samples)), timeout)
    if process.returncode != 0:
        raise AudioDecodeError(stderr.decode(errors="replace").strip()[:300] or "encode failed")
    return stdout


def to_pcm16(samples: np.ndarray) -> bytes:
    scaled = np.rint(np.asarray(samples, dtype=np.float32) * 32_768)
    return np.clip(scaled, -32_768, 32_767).astype("<i2").tobytes()


def from_pcm16(data: bytes) -> np.ndarray:
    usable = len(data) - len(data) % 2
    return np.frombuffer(data[:usable], dtype="<i2").astype(np.float32) / 32_768


def to_wav(samples: np.ndarray, rate: int) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(to_pcm16(samples))
    return buffer.getvalue()


def b64_pcm16(samples: np.ndarray) -> str:
    return base64.b64encode(to_pcm16(samples)).decode("ascii")


class StreamResampler:
    """Wire audio (24 kHz) to the recognizers' 16 kHz, keeping filter state across chunks."""

    def __init__(self, source_rate: int = WIRE_RATE, target_rate: int = ASR_RATE) -> None:
        self._identity = source_rate == target_rate
        self._stream = (
            None
            if self._identity
            else soxr.ResampleStream(source_rate, target_rate, 1, dtype="float32")
        )

    def push(self, samples: np.ndarray) -> np.ndarray:
        if self._stream is None:
            return samples
        return self._stream.resample_chunk(samples)


def resample(samples: np.ndarray, source_rate: int, target_rate: int) -> np.ndarray:
    if source_rate == target_rate:
        return samples
    return soxr.resample(samples, source_rate, target_rate).astype(np.float32)
