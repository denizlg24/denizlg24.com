# Speech

Self-hosted transcription, synthesis and realtime voice. See AGENTS.md.

```bash
scripts/fetch-models.sh ~/.cache/speech-models
SPEECH_MODELS_DIR=~/.cache/speech-models SPEECH_PUBLIC_URL=http://localhost:3013 uv run uvicorn speech.app:app --app-dir src --port 3013
uv run pytest
uv run ruff check .
```
