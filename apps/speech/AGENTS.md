# apps/speech

Realtime voice, transcription and read-aloud. FastAPI, one worker, every model resident and
on CPU. Not a workspace. Wire types: `@repo/schemas` `speech`. Models: `src/speech/engines.py`.

```sh
scripts/fetch-models.sh <dir>      # about 1.4 GB
SPEECH_MODELS_DIR=<dir> SPEECH_PUBLIC_URL=http://localhost:3013 \
  uv run uvicorn speech.app:app --app-dir src --port 3013
uv run python scripts/realtime-e2e.py --models <dir>
```

Without `SPEECH_PUBLIC_URL` a minted socket key points at production, which does not know it.

- **The socket speaks the subset of OpenAI's Realtime protocol the phone uses.** A new event
  the phone depends on must be emitted here too, or it silently stops reacting.
- **The LLM is web's.** Each response posts the conversation to the `llm.url` web put in the
  session, with the HMAC token web minted, and reads NDJSON back. Tools are never run here:
  a call goes to the phone and its output comes back as an item.
- Turn detection mirrors `semantic_vad` (constants in `realtime.py`). Starting to talk over a
  reply takes longer than starting a turn, so echo or a cough does not cut it off.
- **The first synthesis chunk is cut at the earliest pause** (`SpeechChunker`). Nothing plays
  until it is done, so that cut is what sets latency.
- **Never use sherpa-onnx's Kokoro lexicon path**: it silently drops every word the lexicon
  lacks. Text goes through misaki and reaches Kokoro as phonemes. Install misaki without
  `[en]`, which pulls in torch.
- **The GPU is taken.** The local LLM fills it (`infra/llm/README.md`), so anything here on
  `SPEECH_PROVIDER=cuda` needs that shrunk first, and a CUDA 12 onnxruntime: 13 dropped
  the card.
- Every outbound request sends `USER_AGENT`: Cloudflare answers Python's default with a 403,
  which reads as "Issuer unavailable" on every authenticated route.
- Socket keys, sessions and conversations are in memory. A redeploy drops live calls and the
  phone reconnects through web.
