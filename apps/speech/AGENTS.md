# Speech (`apps/speech`, speech.denizlg24.com)

Self-hosted speech for everything that hears or talks: Jarvis's realtime voice,
voice-note and dictation transcription, and read-aloud. FastAPI on Forge, one
worker, every model resident and on CPU (the GTX 1060 has no driver yet).

| Job | Model | Notes |
|---|---|---|
| Realtime ASR | Nemotron 3.5 ASR streaming 0.6B, 560 ms chunks, int8 | pinned to `SPEECH_STREAMING_LANGUAGE` (`en`); `auto` detects |
| File ASR | Parakeet TDT 0.6B v3, int8 | VAD-cut into ≤25 s segments |
| TTS | Kokoro 82M (multi-lang v1.0), fp32 | phonemes from misaki, 24 kHz |
| VAD | Silero v5 | 32 ms frames |
| End of turn | Smart Turn v3.2 (CPU) | last 8 s of the turn |

Routes: `GET /healthz`; with a deniz auth superuser token for
`https://speech.denizlg24.com`: `POST /v1/transcriptions` (multipart `file`,
anything ffmpeg reads), `POST /v1/speech` (`{text, voice, speed?, format: mp3|wav|pcm}`),
`GET /v1/models`, `POST /v1/realtime/client_secrets`; `WS /v1/realtime` with a
single-use `ss_…` key in `Authorization: Bearer`. Wire types live in
`@repo/schemas` `speech`.

Local: `scripts/fetch-models.sh <dir>` (≈1.4 GB), then
`SPEECH_MODELS_DIR=<dir> SPEECH_PUBLIC_URL=http://localhost:3013 uv run uvicorn speech.app:app --app-dir src --port 3013`
(without `SPEECH_PUBLIC_URL` a minted socket key points at production, which does not hold it).
`uv run python scripts/realtime-e2e.py --models <dir>` drives a realtime session
end to end with the real models and a scripted LLM and prints event timings.

Things worth knowing before touching this:

- **The socket speaks OpenAI's Realtime protocol, the subset Jarvis uses.** The
  phone's Swift client and transcript reducer are unchanged: same event names
  (`input_audio_buffer.speech_started`, `response.output_audio.delta`,
  `response.function_call_arguments.done`, `conversation.item.truncate`, …),
  PCM16 24 kHz both ways. A new event the phone depends on must be emitted
  here too, or the phone silently stops reacting to it.
- **The LLM is web's, not ours.** Each response POSTs the whole conversation to
  the `llm.url` web put in the session (`/api/jarvis/voice/turn`) with the
  per-session HMAC token web minted, and reads NDJSON back: `text`,
  `tool-call`, `error`, `done`. Tools are never run here — a call goes to the
  phone as `function_call_arguments.done`, and its output comes back as a
  `function_call_output` item followed by `response.create`, exactly as with
  OpenAI. Usage is logged by web; `response.done` carries none, so the phone
  reports nothing.
- **Turn detection mirrors `semantic_vad`.** Silero opens a turn after 96 ms
  of speech (256 ms while a reply may still be playing, so echo or a cough
  does not cut Jarvis off); after 192 ms of silence Smart Turn judges the turn
  and is re-asked every 320 ms; eagerness sets the probability that ends it
  (high 0.3, auto/medium 0.5, low 0.7) and the longest pause before the turn
  is taken anyway (0.7 / 1.5 / 3 s). A verdict on a pause he has since spoken
  through is discarded (`_pause_epoch`).
- **Speech starting cancels the response in flight** (`interrupt_response`):
  the LLM stream and synthesis stop, `response.done` says `cancelled`, and the
  phone's `conversation.item.truncate` cuts the assistant text to what was
  played, proportionally within the chunk.
- **The first synthesis chunk is cut at the earliest pause** (`SpeechChunker`):
  Kokoro's time grows with length and nothing plays until the first chunk is
  done, so that cut is the latency lever. Later chunks are whole sentences,
  synthesised while earlier audio plays.
- **Never use sherpa-onnx's Kokoro lexicon path.** It drops every word the
  lexicon lacks without a sound — "Deniz", "CPU", "What's" all vanished in
  testing. Text goes through misaki (dictionary, then espeak-ng) and reaches
  Kokoro as `phoneme_codepoints`. Install misaki **without** `[en]`: that
  extra pulls spacy-curated-transformers and torch, gigabytes in the image;
  `en_core_web_sm` is a pinned wheel so nothing downloads at runtime.
- **No GPU yet.** The 1060 is Pascal: the NVIDIA 580 driver branch is its
  last and CUDA 13 dropped it, so a GPU build means the proprietary driver,
  the container toolkit, a Forge reboot and a CUDA 12 onnxruntime. Synthesis
  is the stage that would gain most. `SPEECH_PROVIDER=cuda` is the switch
  once that exists.
- **Every outbound request names itself** (`USER_AGENT`): Cloudflare's bot
  check answers Python's default User-Agent with 403 (error 1010), which
  showed up as "Issuer unavailable" on every authenticated route.
- **Everything is in memory**: socket keys, sessions (max 3), conversation
  state. A redeploy drops live calls; the phone reconnects through web.
