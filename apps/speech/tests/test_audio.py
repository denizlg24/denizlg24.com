import io
import wave

import numpy as np
import pytest

from speech.audio import (
    AudioDecodeError,
    StreamResampler,
    decode_file,
    from_pcm16,
    to_pcm16,
    to_wav,
)

LSB = 1 / 32768


def _sine(rate: int, seconds: float, amplitude: float = 0.5, hz: float = 440.0) -> np.ndarray:
    t = np.arange(int(rate * seconds), dtype=np.float64) / rate
    return (amplitude * np.sin(2 * np.pi * hz * t)).astype(np.float32)


def test_pcm16_round_trip_is_within_one_lsb() -> None:
    samples = np.linspace(-1.0, 1.0, 2001, dtype=np.float32)
    back = from_pcm16(to_pcm16(samples))
    assert back.dtype == np.float32
    assert back.shape == samples.shape
    assert np.max(np.abs(back - samples)) <= LSB


def test_pcm16_round_trips_a_sine() -> None:
    samples = _sine(24_000, 0.1)
    back = from_pcm16(to_pcm16(samples))
    assert np.max(np.abs(back - samples)) <= LSB


def test_pcm16_is_two_bytes_per_sample() -> None:
    assert len(to_pcm16(np.zeros(123, dtype=np.float32))) == 246


def test_pcm16_of_nothing_is_empty() -> None:
    assert to_pcm16(np.zeros(0, dtype=np.float32)) == b""
    assert from_pcm16(b"").shape == (0,)


def test_pcm16_clips_values_beyond_full_scale() -> None:
    samples = np.array([2.0, -2.0, 1.5, -10.0], dtype=np.float32)
    back = from_pcm16(to_pcm16(samples))
    expected = np.array([1.0, -1.0, 1.0, -1.0], dtype=np.float32)
    assert np.max(np.abs(back - expected)) <= LSB


def test_from_pcm16_ignores_trailing_odd_byte() -> None:
    samples = _sine(24_000, 0.01)
    data = to_pcm16(samples)
    back = from_pcm16(data + b"\x7f")
    assert back.shape == samples.shape
    assert np.array_equal(back, from_pcm16(data))


def test_from_pcm16_of_one_byte_is_empty() -> None:
    assert from_pcm16(b"\x01").shape == (0,)


@pytest.mark.parametrize("rate", [16_000, 24_000, 44_100])
def test_to_wav_is_a_mono_16_bit_wav(rate: int) -> None:
    samples = _sine(rate, 0.25)
    with wave.open(io.BytesIO(to_wav(samples, rate)), "rb") as reader:
        assert reader.getnchannels() == 1
        assert reader.getsampwidth() == 2
        assert reader.getframerate() == rate
        assert reader.getnframes() == len(samples)


def test_to_wav_frames_carry_the_samples() -> None:
    samples = _sine(24_000, 0.05)
    with wave.open(io.BytesIO(to_wav(samples, 24_000)), "rb") as reader:
        frames = reader.readframes(reader.getnframes())
    assert np.max(np.abs(from_pcm16(frames) - samples)) <= LSB


async def test_decode_file_resamples_wav_to_16k_mono() -> None:
    samples = _sine(24_000, 1.0)
    decoded = await decode_file(to_wav(samples, 24_000))
    assert decoded.dtype == np.float32
    assert decoded.ndim == 1
    assert abs(len(decoded) - 16_000) <= 160
    assert 0.4 <= float(np.max(np.abs(decoded))) <= 0.6


async def test_decode_file_rejects_garbage() -> None:
    with pytest.raises(AudioDecodeError):
        await decode_file(b"this is definitely not audio" * 100)


async def test_decode_file_rejects_empty_input() -> None:
    with pytest.raises(AudioDecodeError):
        await decode_file(b"")


MAX_HELD_BACK = 640


def _push_in_50ms_chunks(resampler: StreamResampler, samples: np.ndarray) -> int:
    total = 0
    for start in range(0, len(samples), 1_200):
        total += len(resampler.push(samples[start : start + 1_200]))
    return total


def test_stream_resampler_holds_back_at_most_40ms_of_one_second() -> None:
    total = _push_in_50ms_chunks(StreamResampler(), _sine(24_000, 1.0))
    assert 16_000 - MAX_HELD_BACK <= total <= 16_000


def test_stream_resampler_releases_held_back_tail_as_more_audio_arrives() -> None:
    resampler = StreamResampler()
    total = _push_in_50ms_chunks(resampler, _sine(24_000, 1.0))
    total += _push_in_50ms_chunks(resampler, np.zeros(24_000, dtype=np.float32))
    assert abs(total - 32_000) <= MAX_HELD_BACK


def test_stream_resampler_output_is_float32_mono() -> None:
    resampler = StreamResampler()
    outputs = [resampler.push(_sine(24_000, 0.05)) for _ in range(10)]
    produced = [out for out in outputs if len(out)]
    assert produced
    for out in produced:
        assert out.dtype == np.float32
        assert out.ndim == 1
