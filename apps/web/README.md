# web

The private admin dashboard at `admin.denizlg24.com` and the API behind it. The
desktop app, the iPhone apps, the browser extension and the MCP server all use that
API. Next.js with MongoDB, deployed by Forge from its own Dockerfile.

The public site is [`apps/site`](../site). It has no database: it renders what is
published here and passes `/api/*` through.

- Pages are thin wrappers over [`packages/admin`](../../packages/admin).
- Request and response shapes are Zod schemas in
  [`packages/schemas`](../../packages/schemas).
- Domain rules are listed in [`AGENTS.md`](AGENTS.md).

## Language models

All model calls go through `lib/llm-service.ts`, which logs usage and picks the
model. Application code never imports a provider SDK. The provider code is in
`lib/llm-transports/`.

| Path | Used for |
| --- | --- |
| Vercel AI Gateway | The default for everything |
| A connected Claude or ChatGPT subscription | Text jobs, when one is active in Settings |
| Direct providers | Only what the Gateway cannot carry: image embeddings, speech and realtime voice |

Prices of the direct providers are constants kept by hand, so a wrong one shows as
wrong spend.

- `AI_GATEWAY_API_KEY` is server-only. A connection stored in Settings wins over
  it.
- Models are chosen under `/admin/dashboard/settings`, not by environment
  variables. An empty setting follows the active subscription where one can be
  used, else the default in `lib/llm-model-settings.ts`.
- `LLM_LIVE_TESTS=1` turns on the tests in `lib/llm-live.test.ts`, which call the
  real Gateway and cost money. Never set it for untrusted pull requests.

## Development

```sh
bunx turbo dev --filter=web
```

Tests need `MONGODB_URI` and `MONGO_RESOURCE_URI`; dummy values are enough. A
production build also needs `RESEND_API_KEY`.
