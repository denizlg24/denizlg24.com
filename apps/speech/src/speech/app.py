import asyncio
import logging
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime
from typing import Annotated, Literal

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, Request, UploadFile, WebSocket
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field
from starlette.websockets import WebSocketDisconnect

from .audio import (
    AudioDecodeError,
    AudioTooLongError,
    decode_file,
    encode_mp3,
    to_pcm16,
    to_wav,
)
from .auth import USER_AGENT, IssuerUnavailableError, TokenVerifier, bearer_token
from .config import Settings
from .engines import (
    DEFAULT_VOICE,
    KOKORO_VOICES,
    OFFLINE_MODEL,
    STREAMING_MODEL,
    TTS_MODEL,
    Engines,
)
from .realtime import ClientSecretRequest, ClientSecrets, RealtimeSession

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger("speech")

MAX_REALTIME_SESSIONS = 3
MAX_SPEECH_CHARS = 5_000


class State:
    settings: Settings
    engines: Engines | None = None
    verifier: TokenVerifier | None = None
    secrets: ClientSecrets
    http: httpx.AsyncClient | None = None
    sessions = 0


state = State()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    state.settings = Settings()
    state.verifier = TokenVerifier(state.settings.issuer, state.settings.resource)
    state.secrets = ClientSecrets()
    http = httpx.AsyncClient(
        timeout=httpx.Timeout(connect=10.0, read=120.0, write=30.0, pool=10.0),
        headers={"User-Agent": USER_AGENT},
    )
    state.http = http
    engines = await asyncio.to_thread(Engines, state.settings)
    await asyncio.to_thread(engines.warm_up)
    state.engines = engines
    log.info("models loaded")
    yield
    state.engines = None
    state.http = None
    await http.aclose()


app = FastAPI(title="Speech", version="1.0.0", lifespan=lifespan, docs_url=None, redoc_url=None)


def engines() -> Engines:
    if state.engines is None:
        raise HTTPException(status_code=503, detail="Models are loading")
    return state.engines


async def require_superuser(authorization: Annotated[str | None, Header()] = None) -> None:
    token = bearer_token(authorization)
    if token is None or state.verifier is None:
        raise HTTPException(status_code=401, detail="Unauthorized")
    try:
        verified = await asyncio.to_thread(state.verifier.verify, token)
    except IssuerUnavailableError as error:
        raise HTTPException(status_code=503, detail="Issuer unavailable") from error
    if verified is None or not verified.superuser:
        raise HTTPException(status_code=401, detail="Unauthorized")


Authorized = Depends(require_superuser)


@app.get("/healthz")
async def healthz() -> JSONResponse:
    ready = state.engines is not None
    return JSONResponse({"ok": ready}, status_code=200 if ready else 503)


class TranscriptionResponse(BaseModel):
    text: str
    model: str
    duration_seconds: float = Field(serialization_alias="durationSeconds")


@app.post("/v1/transcriptions", dependencies=[Authorized])
async def transcribe(request: Request, file: UploadFile) -> JSONResponse:
    loaded = engines()
    declared = int(request.headers.get("content-length") or 0)
    limit = state.settings.max_upload_bytes
    if declared > limit + 1024 * 1024:
        raise HTTPException(status_code=413, detail="Audio is too large")
    data = await file.read(limit + 1)
    if not data or len(data) > limit:
        raise HTTPException(status_code=413, detail="Audio is empty or too large")
    try:
        samples = await decode_file(data, max_seconds=state.settings.max_audio_seconds)
    except AudioTooLongError as error:
        raise HTTPException(status_code=413, detail=str(error)) from error
    except AudioDecodeError as error:
        raise HTTPException(status_code=415, detail=f"Unreadable audio: {error}") from error
    result = await asyncio.to_thread(loaded.files.transcribe, samples)
    body = TranscriptionResponse(
        text=result.text, model=OFFLINE_MODEL, duration_seconds=round(result.duration_seconds, 3)
    )
    return JSONResponse(body.model_dump(by_alias=True))


class SpeechRequest(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_SPEECH_CHARS)
    voice: str = DEFAULT_VOICE
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    format: Literal["wav", "mp3", "pcm"] = "mp3"


@app.post("/v1/speech", dependencies=[Authorized])
async def speech(body: SpeechRequest) -> Response:
    loaded = engines()
    if body.voice not in KOKORO_VOICES:
        raise HTTPException(status_code=400, detail="Unknown voice")
    text = body.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Nothing to say")
    samples = await asyncio.to_thread(loaded.tts.synthesize, text, body.voice, body.speed)
    rate = loaded.tts.sample_rate
    headers = {"x-sample-rate": str(rate), "cache-control": "no-store"}
    if body.format == "wav":
        return Response(to_wav(samples, rate), media_type="audio/wav", headers=headers)
    if body.format == "pcm":
        return Response(to_pcm16(samples), media_type="audio/pcm", headers=headers)
    return Response(await encode_mp3(samples, rate), media_type="audio/mpeg", headers=headers)


@app.get("/v1/models", dependencies=[Authorized])
async def models() -> dict:
    return {
        "transcription": OFFLINE_MODEL,
        "streaming": STREAMING_MODEL,
        "speech": TTS_MODEL,
        "voices": list(KOKORO_VOICES),
        "defaultVoice": DEFAULT_VOICE,
    }


@app.post("/v1/realtime/client_secrets", dependencies=[Authorized])
async def client_secret(body: ClientSecretRequest) -> dict:
    engines()
    value, expires_at = state.secrets.mint(body)
    return {
        "value": value,
        "expiresAt": datetime.fromtimestamp(expires_at, UTC).isoformat().replace("+00:00", "Z"),
        "url": state.settings.realtime_url,
    }


@app.websocket("/v1/realtime")
async def realtime(websocket: WebSocket) -> None:
    if state.sessions >= MAX_REALTIME_SESSIONS:
        await websocket.close(code=1013)
        return
    token = bearer_token(websocket.headers.get("authorization"))
    pending = state.secrets.redeem(token) if token else None
    if pending is None or state.engines is None or state.http is None:
        await websocket.close(code=1008)
        return
    # Counted before the first await, so concurrent handshakes cannot overshoot the cap.
    state.sessions += 1
    engines, http = state.engines, state.http

    async def receive() -> str | None:
        try:
            return await websocket.receive_text()
        except WebSocketDisconnect:
            return None

    try:
        await websocket.accept()
        session = RealtimeSession(engines, pending, http, websocket.send_text)
        await session.run(receive)
    except WebSocketDisconnect:
        pass
    except Exception:
        log.exception("realtime session failed")
    finally:
        # Every exit after the reservation releases it, cancellation included.
        state.sessions -= 1
        with suppress(RuntimeError, WebSocketDisconnect):
            await websocket.close()
