# LLM traffic

- **App code calls `../llm-service.ts`, never a provider SDK or URL.** Usage logging
  and model resolution live there. Provider calls live in this directory only.
- Model ids are fully qualified Gateway ids. Model choices are settings
  (`../llm-model-settings.ts`), not environment variables.
- The Gateway credential is the connection stored from Settings when there is one,
  else `AI_GATEWAY_API_KEY` (`../ai-connections/gateway.ts`).
- Subscription models (`parseSubscriptionModel`) use the owner's Claude or ChatGPT
  plan and log $0. The plan-token use is undocumented and can stop working. They
  cannot run `generateStructuredWithTools` or the Jarvis voice model.
- Anthropic models use Anthropic's web search and fetch. Others search through the
  Gateway's Perplexity tool and have no fetch.

## Direct providers

Only for what the Gateway cannot carry, not for convenience:

- `cohere-embeddings.ts`: multimodal embedding. The Gateway drops Cohere's image
  inputs.
- `speech-service.ts` (once `SPEECH_URL` is set), else `openai-transcription.ts`:
  the Gateway has no speech-to-text.
- `openai-realtime.ts`: the Gateway's realtime protocol has no documented wire format
  for the native client (`../jarvis/AGENTS.md`).

Their prices, and Jev's, are constants kept by hand in `llm-service.ts`. A stale or
missing one shows as wrong spend, not as a failure.

## Jev

`evaluateQuestions()` asks typed questions and gets values with probabilities.

- Confidence is the margin between the top two answers (`jevConfidence`), not the
  top probability. A missing distribution means undecided.
- Its callers (triage adjudication, memory formation, and `apps/status/lib/jev.ts`
  with its own client) fail open: on any error they carry on as if it had not run.
- In status only a decided `transient` skips the triage agent.
