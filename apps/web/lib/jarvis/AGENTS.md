# Jarvis (realtime voice)

The phone side is `apps/jarvis-mobile/AGENTS.md`; the self-hosted engine is
`apps/speech/AGENTS.md`.

- **Two engines.** With `SPEECH_URL` and a client for the speech resource, sessions
  run on `apps/speech`; otherwise on OpenAI's realtime API.
  `JARVIS_VOICE_ENGINE=openai|local` forces one. Voices are per engine, and a voice
  from the other falls back to the default.
- On the local engine, speech calls back `/api/jarvis/voice/turn` with an HMAC token
  for one conversation (`voice-token.ts`), derived from `WEB_OAUTH_CLIENT_SECRET`.
  Usage is logged there, not by the phone.
- On OpenAI, a connected ChatGPT plan pays when there is one;
  `JARVIS_REALTIME_BILLING=api` forces the API key. The phone gets only a short-lived
  key.
- The voice model is chosen for time to first token; measure before changing it.
- **The server configures the session**, never the phone: instructions, tools, voice
  and turn detection. Device tools come from `JARVIS_DEVICE_TOOLS`.
- Server tools run without approval as actor `conversation:<id>`. A failure returns
  text for the model, never a 500.
- `compose_view` needs a Gateway model and gets the primary connector's read-only
  catalog tools only. It is capped in steps and time because someone is waiting.
- The morning brief runs on a time budget and every source is optional. What it
  gathers enters the prompt as data.
- Alerts are created inside `notifyDashboard` for `JARVIS_ALERT_KINDS`.
  `DashboardPush.context` is for the model and never appears in the push.
