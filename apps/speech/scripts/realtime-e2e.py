"""Drives a realtime session end to end against the real models, with a scripted LLM.

  uv run python scripts/realtime-e2e.py --models /path/to/models

It speaks synthesised questions into the socket at real-time pace, the way
the phone does, and reports when each server event arrived relative to the
end of the spoken audio: turn detection, transcript, first reply audio.
The token gate is replaced by an always-yes verifier; the LLM is a local
endpoint that streams a fixed reply, or a tool call for the second turn.
"""

import argparse
import asyncio
import base64
import contextlib
import json
import os
import sys
import time
from pathlib import Path

import numpy as np
import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from speech import app as service
from speech.audio import resample, to_pcm16
from speech.auth import AccessToken

SPEECH_PORT = 3913
LLM_PORT = 3914
TURNS = [
    "What's the weather looking like in Lisbon this afternoon?",
    "Set a timer for ten minutes, please.",
]


class AllowAll:
    def verify(self, _token: str) -> AccessToken:
        return AccessToken("owner", "client", ("superuser",), False, True)


llm = FastAPI()
seen_payloads: list[dict] = []


@llm.post("/turn")
async def turn(request: Request) -> StreamingResponse:
    payload = await request.json()
    seen_payloads.append(payload)
    items = payload["items"]
    last = items[-1] if items else {}

    async def stream():
        if last.get("type") == "message" and "timer" in last.get("text", "").lower():
            await asyncio.sleep(0.3)
            yield (
                json.dumps(
                    {
                        "type": "tool-call",
                        "callId": "call_1",
                        "name": "start_timer",
                        "arguments": '{"seconds":600}',
                    }
                )
                + "\n"
            )
            yield json.dumps({"type": "done"}) + "\n"
            return
        if any(item.get("type") == "function_call_output" for item in items) and not any(
            item.get("type") == "message"
            and item.get("role") == "assistant"
            and "minutes" in item.get("text", "")
            for item in items
        ):
            reply = "Ten minutes, sir. Starting now."
        else:
            reply = (
                "Sunny and nineteen degrees this afternoon, sir. A light breeze off the river, "
                "nothing that should trouble your plans."
            )
        await asyncio.sleep(0.35)
        for word in reply.split(" "):
            yield json.dumps({"type": "text", "text": word + " "}) + "\n"
            await asyncio.sleep(0.02)
        yield json.dumps({"type": "done"}) + "\n"

    return StreamingResponse(stream(), media_type="application/x-ndjson")


async def serve(application, port: int) -> uvicorn.Server:
    server = uvicorn.Server(
        uvicorn.Config(application, host="127.0.0.1", port=port, log_level="warning")
    )
    asyncio.get_running_loop().create_task(server.serve())
    while not server.started:
        await asyncio.sleep(0.1)
    return server


async def main() -> None:
    import httpx
    import websockets

    parser = argparse.ArgumentParser()
    parser.add_argument("--models", required=True)
    args = parser.parse_args()
    os.environ["SPEECH_MODELS_DIR"] = args.models
    os.environ["SPEECH_PUBLIC_URL"] = f"http://127.0.0.1:{SPEECH_PORT}"

    await serve(llm, LLM_PORT)
    started = time.monotonic()
    await serve(service.app, SPEECH_PORT)
    service.state.verifier = AllowAll()
    print(f"service ready in {time.monotonic() - started:.1f}s")

    engines = service.state.engines
    assert engines is not None
    voices = ["am_michael", "bf_emma"]
    clips = []
    for index, text in enumerate(TURNS):
        audio = engines.tts.synthesize(text, voices[index % len(voices)])
        clips.append(resample(audio, engines.tts.sample_rate, 24_000))

    async with httpx.AsyncClient() as client:
        reply = await client.post(
            f"http://127.0.0.1:{SPEECH_PORT}/v1/realtime/client_secrets",
            headers={"authorization": "Bearer test"},
            json={
                "session": {
                    "instructions": "Be brief.",
                    "tools": [
                        {
                            "type": "function",
                            "name": "start_timer",
                            "description": "Start a timer",
                            "parameters": {"type": "object", "properties": {}},
                        }
                    ],
                    "voice": "bm_george",
                    "turnDetection": {"eagerness": "auto"},
                },
                "llm": {
                    "url": f"http://127.0.0.1:{LLM_PORT}/turn",
                    "token": "e2e-callback-token-0000",
                },
            },
        )
        reply.raise_for_status()
        secret = reply.json()

    failures: list[str] = []
    async with websockets.connect(
        secret["url"], additional_headers={"authorization": f"Bearer {secret['value']}"}
    ) as socket:
        events: asyncio.Queue[dict] = asyncio.Queue()

        async def reader():
            async for raw in socket:
                events.put_nowait(json.loads(raw))

        reading = asyncio.create_task(reader())
        first = await asyncio.wait_for(events.get(), 10)
        assert first["type"] == "session.created", first

        silence = np.zeros(int(0.05 * 24_000), dtype=np.float32)

        tails: list[asyncio.Task] = []

        async def speak(clip: np.ndarray, trailing_seconds: float) -> float:
            # One sender at a time, as on the phone: stop the previous silence tail first.
            for previous in tails:
                previous.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await previous
            tails.clear()
            step = int(0.05 * 24_000)
            for start in range(0, len(clip), step):
                chunk = to_pcm16(clip[start : start + step])
                await socket.send(
                    json.dumps(
                        {
                            "type": "input_audio_buffer.append",
                            "audio": base64.b64encode(chunk).decode(),
                        }
                    )
                )
                await asyncio.sleep(0.05)
            ended = time.monotonic()

            async def tail():
                for _ in range(int(trailing_seconds / 0.05)):
                    await socket.send(
                        json.dumps(
                            {
                                "type": "input_audio_buffer.append",
                                "audio": base64.b64encode(to_pcm16(silence)).decode(),
                            }
                        )
                    )
                    await asyncio.sleep(0.05)

            tails.append(asyncio.create_task(tail()))
            return ended

        async def collect(ended: float, until: str = "response.done", limit: float = 20.0):
            marks: dict[str, float] = {}
            audio_seconds = 0.0
            seen: list[dict] = []
            deadline = time.monotonic() + limit
            while time.monotonic() < deadline:
                try:
                    event = await asyncio.wait_for(events.get(), deadline - time.monotonic())
                except TimeoutError:
                    break
                seen.append(event)
                kind = event["type"]
                marks.setdefault(kind, time.monotonic() - ended)
                if kind == "response.output_audio.delta":
                    audio_seconds += len(base64.b64decode(event["delta"])) / 2 / 24_000
                if kind == until:
                    break
            return marks, audio_seconds, seen

        # Turn 1: a question, answered in speech.
        await asyncio.sleep(0.5)
        ended = await speak(clips[0], 3.0)
        marks, audio_seconds, seen = await collect(ended)
        transcript = next(
            (
                e["transcript"]
                for e in seen
                if e["type"] == "conversation.item.input_audio_transcription.completed"
            ),
            "",
        )
        partials = sum(
            1 for e in seen if e["type"] == "conversation.item.input_audio_transcription.delta"
        )
        print(f"\nturn 1 transcript: {transcript!r} ({partials} partial deltas)")
        for key in [
            "input_audio_buffer.speech_started",
            "input_audio_buffer.speech_stopped",
            "conversation.item.input_audio_transcription.completed",
            "response.created",
            "response.output_audio.delta",
            "response.done",
        ]:
            print(f"  {key:58s} {marks.get(key, float('nan')):+.3f}s")
        print(f"  reply audio: {audio_seconds:.2f}s")
        if "lisbon" not in transcript.lower():
            failures.append("turn 1 transcript missed the question")
        if "response.output_audio.delta" not in marks:
            failures.append("turn 1 produced no audio")

        # Turn 2: a tool call, its output, then the spoken confirmation.
        await asyncio.sleep(1.0)
        ended = await speak(clips[1], 3.0)
        marks, _, seen = await collect(ended)
        call = next((e for e in seen if e["type"] == "response.function_call_arguments.done"), None)
        print(f"\nturn 2 tool call: {call and call['name']} {call and call['arguments']}")
        print(
            f"  speech_stopped {marks.get('input_audio_buffer.speech_stopped', float('nan')):+.3f}s"
            f"  call {marks.get('response.function_call_arguments.done', float('nan')):+.3f}s"
        )
        if call is None:
            failures.append("turn 2 made no tool call")
        else:
            # He speaks again while the tool runs; its output lands after that turn.
            await asyncio.sleep(0.3)
            ended = await speak(clips[0], 3.0)
            marks, _, seen = await collect(ended, until="never", limit=6.0)
            for e in seen:
                if e["type"].startswith(
                    ("input_audio_buffer.speech", "response.created", "response.done")
                ) or e["type"].endswith("transcription.completed"):
                    detail = (
                        e.get("response", {}).get("status")
                        or e.get("transcript")
                        or e.get("item_id")
                    )
                    print(f"    {e['type']} {detail}")
            statuses = [e["response"]["status"] for e in seen if e["type"] == "response.done"]
            print(f"  turn during the tool call answered: {statuses}")
            if "completed" not in statuses:
                failures.append("the turn spoken during a tool call went unanswered")
            await socket.send(
                json.dumps(
                    {
                        "type": "conversation.item.create",
                        "item": {
                            "type": "function_call_output",
                            "call_id": call["call_id"],
                            "output": "Timer started.",
                        },
                    }
                )
            )
            await socket.send(json.dumps({"type": "response.create"}))
            marks, audio_seconds, seen = await collect(time.monotonic())
            text = next(
                (
                    e["transcript"]
                    for e in seen
                    if e["type"] == "response.output_audio_transcript.done"
                ),
                "",
            )
            first_audio = marks.get("response.output_audio.delta", float("nan"))
            print(f"  after tool output: {text!r}, first audio {first_audio:+.3f}s")
            if not text:
                failures.append("no reply after the tool output")
            elif "ten minutes" not in text.lower():
                failures.append("the reply after the tool output lacked the timer confirmation")
            last_payload = seen_payloads[-1]["items"]
            kinds = [i["type"] for i in last_payload]
            print(f"  history sent to the LLM: {kinds}")
            for index, item in enumerate(last_payload):
                if item["type"] == "function_call":
                    follower = last_payload[index + 1] if index + 1 < len(last_payload) else {}
                    if follower.get("type") != "function_call_output":
                        failures.append("a tool output does not directly follow its call")

        # Barge-in: talk over a reply and expect it cancelled.
        await asyncio.sleep(0.5)
        ended = await speak(clips[0], 0.3)
        await asyncio.sleep(0.9)
        await speak(clips[1][:24_000], 2.0)
        marks, _, seen = await collect(time.monotonic(), limit=15)
        statuses = [e["response"]["status"] for e in seen if e["type"] == "response.done"]
        print(f"\nbarge-in response statuses: {statuses}")
        if "cancelled" not in statuses:
            failures.append("speaking over a reply did not cancel it")

        reading.cancel()

    print("\nFAILED: " + "; ".join(failures) if failures else "\nall checks passed")
    os._exit(1 if failures else 0)


if __name__ == "__main__":
    asyncio.run(main())
