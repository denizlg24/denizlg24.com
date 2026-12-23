# llm-gateway

The public API of llms.denizlg24.com: an OpenAI and Anthropic compatible proxy
in front of llama.cpp, with keys, limits, a queue per model, traces, samples,
retention and evaluation runs. Spec: `docs/internal/plans/047-llm-platform.md`.

| Variable | |
|---|---|
| `DATABASE_URL` | Postgres; migrations from `@repo/llm-core` are applied at start |
| `LLMS_INTERNAL_TOKEN` | bearer of `/internal/*`, 16 characters or more |
| `LLMS_CONSOLE_URL` | where `/` redirects |
| `LLMS_METRICS_TOKEN` | optional; without it `/metrics` is 404 |
| `LLMS_GPU_METRICS_URL` | optional `nvidia_gpu_exporter` endpoint |
| `*_API_KEY` | engine keys, named by a model's `upstreamKeyEnv` |
| `FORGE_GIT_SHA`, `PORT` | version (`dev`), port (3000) |

Timeouts and size bounds are `createGateway`'s `safety` option
(`src/safety.ts`); the entry point uses the defaults.

```sh
bun run dev        # env from .env.llms
bun run typecheck
bun run build      # dist/index.js
```
