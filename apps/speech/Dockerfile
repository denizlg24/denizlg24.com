FROM python:3.12-slim-bookworm AS models
RUN apt-get update \
    && apt-get install -y --no-install-recommends bzip2 ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
COPY apps/speech/scripts/fetch-models.sh /fetch-models.sh
RUN bash /fetch-models.sh /models

FROM python:3.12-slim-bookworm AS dependencies
COPY --from=ghcr.io/astral-sh/uv:0.10.4 /uv /uvx /bin/
WORKDIR /app
ENV UV_LINK_MODE=copy
COPY apps/speech/pyproject.toml apps/speech/uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-dev --no-install-project

FROM python:3.12-slim-bookworm AS runtime
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

ENV OMP_NUM_THREADS=1 \
    PYTHONUNBUFFERED=1 \
    HF_HUB_OFFLINE=1 \
    TRANSFORMERS_OFFLINE=1 \
    TRANSFORMERS_VERBOSITY=error \
    SPEECH_MODELS_DIR=/models \
    PATH="/app/.venv/bin:$PATH"

COPY --from=dependencies /app/.venv /app/.venv
COPY --from=models /models /models
COPY apps/speech/src /app/src

RUN python -c "import sys; sys.path.insert(0, '/app/src'); from speech.engines import Engines; from speech.config import Settings; Engines(Settings()).warm_up(); print('models verified')"

EXPOSE 8095
HEALTHCHECK --interval=10s --timeout=3s --start-period=60s --retries=6 \
  CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8095/healthz', timeout=2)"]

CMD ["uvicorn", "speech.app:app", "--app-dir", "/app/src", "--host", "0.0.0.0", "--port", "8095", "--workers", "1", "--no-access-log", "--ws-ping-interval", "20"]
