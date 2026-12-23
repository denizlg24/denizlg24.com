# ai gateway

The owner's console for the LLM platform: traces, sessions, keys, models,
prompts, playground, datasets, evals and hardware. It reads the platform's
Postgres directly and talks to the gateway only for live state, chat, cancel
and reload. `https://ai-gateway.denizlg24.com`; the model API it manages is
`https://llms.denizlg24.com`.

```sh
bun run --cwd apps/ai-gateway dev        # http://localhost:3014
bun run --cwd apps/ai-gateway typecheck
bun run --cwd apps/ai-gateway build      # needs no env
```

| Variable | |
|---|---|
| `DATABASE_URL` | The platform's Postgres, schema in `packages/llm-core` |
| `LLMS_PUBLIC_URL` | This console's origin; sign-in redirects and the origin check use it |
| `LLMS_API_URL` | Public API base printed in snippets |
| `LLMS_GATEWAY_URL` | Where the gateway's `/internal/*` answers |
| `LLMS_INTERNAL_TOKEN` | Bearer for `/internal/*` |
| `DENIZ_AUTH_CLIENT_ID`, `DENIZ_AUTH_CLIENT_SECRET` | Confidential client on deniz auth, redirect under `/auth` |
| `DENIZ_AUTH_SECRET` | Seals the session cookie |

`/healthz` answers without a session or a database.
