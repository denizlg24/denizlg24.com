# Jarvis for iPhone

One owner-only app (`com.denizlg24.jarvis`) replacing the Dashboard, Hours and
Voice apps: a realtime voice agent on the first tab, the dashboard cockpit
(Today · Inbox · Money · More), and Hours under More, with every widget, Live
Activity and App Intent the three apps had. Single-user copy rules apply.
`apps/hours-mobile` and `apps/voice-mobile` still build but are superseded;
`apps/dashboard-mobile` was moved here (`git log --follow`).

## Voice

- **The phone talks to OpenAI directly; web holds the key.** `POST
  /api/admin/jarvis/session` mints a 5-minute ephemeral secret
  (`lib/llm-transports/openai-realtime.ts`) for a session already configured
  server-side: instructions, `semantic_vad` (eagerness from Settings),
  `gpt-4o-mini-transcribe` input transcription, PCM16 24 kHz both ways, the
  voice, and every tool. Model `gpt-realtime-2.1` unless
  `JARVIS_REALTIME_MODEL` says otherwise. Each session records into a
  Conversation (title `Jarvis · …`), which scopes the sandbox and receives the
  transcript (`PUT /jarvis/conversations/:id`), so voice turns are memory
  evidence like chat turns.
- **Audio never crosses into JavaScript.** `JarvisRealtime.swift` owns the
  WebSocket (the ephemeral key in the `Authorization` header only — sending
  the subprotocol form too is refused) and
  an `AVAudioEngine` with voice processing (echo cancellation): mic frames are
  converted to 24 kHz PCM16 and appended, audio deltas are scheduled on a
  player node. JS gets every other server event as JSON (`onRealtimeEvent`),
  connection state and ~15 Hz levels for the orb.
- **Barge-in is native** because only native knows what was heard: on
  `speech_started` the player is flushed and the assistant item truncated at
  the frames actually played back.
- **Tools.** Device tools (`JARVIS_DEVICE_TOOLS` in `@repo/schemas`, run in
  `features/jarvis/device-tools.ts`): AlarmKit alarms and timers, local
  notifications (prefix `jarvis.`; Hours owns `hours.`, the dashboard
  `local.`), Apple Reminders (EventKit), Apple Music (MusicKit system player),
  Apple Weather (WeatherKit, a named place or the current location; Apple's
  attribution link shows on the Jarvis screen once weather was used),
  URLs, Shortcuts, clipboard, device status, `end_session`. Everything else is
  a server tool posted to `/jarvis/tools`: the primary MCP connector's compact
  surface (catalog tools), the in-app agent's built-ins (sandbox, runtime,
  `save_memory`) and `delegate_to_agent` (a background agent run; `wait`
  holds up to ~100 s). Everything runs unasked: it is the owner speaking. The
  instructions require a spoken confirmation before destructive or
  outward-facing actions.
- **Turn flow.** When a response with function calls is done, outputs are
  sent as `function_call_output` items and one `response.create` follows
  once all of them are in. `end_session` hangs up after the reply finishes
  playing. A drop or the 60-minute session limit reconnects into the same
  conversation (the server recaps the last turns into the new instructions);
  a conversation idle for 15 minutes starts fresh.
- **Usage** is reported from each `response.done` to `/jarvis/usage`. A
  connected ChatGPT plan pays for sessions (logged at $0); without one,
  `OPENAI_API_KEY` does and `llm-service` prices it (`OPENAI_REALTIME_PRICING`).
- **Ways in:** the Jarvis tab's orb, `jarvis://listen`, `AskJarvisIntent`
  (Siri "Ask Jarvis", Shortcuts, Action Button) and the Ask Jarvis Control
  Center control. Intents set `jarvis.pendingURL`; `JarvisRuntime` takes it
  on foreground, as it does a tapped Spotlight result.
- **Background:** `UIBackgroundModes: audio` keeps a session going with the
  screen locked. Music keeps playing ducked under the conversation
  (`.duckOthers`).

## Stack

Expo SDK 57, expo-router (`src/app`), native tabs Jarvis · Today · Inbox ·
Money · More; Calendar (`/calendar`) and Hours (`/hours`, with history, pay,
shift, jobs and reminder sheets) are pushed root-stack screens so their old
paths keep working. TanStack Query, `@repo/native-ui`, `@repo/schemas` for
every response type. The dashboard's notes from its old AGENTS.md hold:
workspace pages are native documents with revision-aware ops, the query
cache survives a launch, `KeyboardDock` for pinned composers, email HTML is
the only WebView, the authenticator shows server-computed codes.

## Native

`modules/jarvis-native` (pod `JarvisNative`): session keychain, snapshots,
Spotlight, the Hours overview → Live Activity/widgets sync, device
registration, realtime, alarms, reminders, music. `Shared/` is compiled into
the pod and both extensions; `Intents/` into the app and the widget
extension. `JARVIS_EXTENSION` keeps ActivityKit writes out of the extensions.
`targets/widgets` is one bundle: Hours shift/week widgets, shift Live
Activity, shift control, Ask Jarvis control, AlarmKit countdown activity
(iOS 26, required for timers), Today, board todos, next class, budget,
watchlist. `targets/share` saves notes from the share sheet.

- **One device registration, sent from Swift.** `PUT /mobile/devices/:id` is
  whole-body; JS hands the APNs token and notification toggles to
  `setPushRegistration` and `DeviceRegistrar` sends them with the Live
  Activity tokens as `app: "jarvis"`. Web pushes the Hours Live Activity and
  dashboard alerts to `jarvis` installs with the `com.denizlg24.jarvis`
  topic.
- **Settings keys in the App Group:** `settings` (dashboard notifications,
  Jarvis voice/eagerness), `hoursSettings`, `pushRegistration`.
- `withSceneLifecycle` is applied (the iOS 27 SDK refuses to launch without
  it); Expo modules compile from source (`usePrecompiledModules: false`).

## Sign-in

`@repo/native-auth` on the "iPhone apps" native client, redirect
`com.denizlg24.jarvis:/oauth/callback` (added to
`auth_oauth_client.redirect_uris` by hand on 2026-12-05).

## Releases

`.github/workflows/jarvis-ios.yml`: PRs typecheck, test and archive unsigned;
every push to main touching the app archives with App Store profiles
(`scripts/store-profile.ts`, three targets) and uploads to TestFlight
(internal testing only), build number = run number. Secrets live in the
`jarvis-release` environment (main only): run
`bun apps/jarvis-mobile/scripts/setup-release-secrets.ts` to copy them from
`.env.ios`; until then the job exits green with a notice.

Portal-only setup (done 2026-12-05): the App Store Connect app record
("Jarvis - denizlg24"), the App Group on all three bundle ids, and Time
Sensitive Notifications, WeatherKit and MusicKit on the app id.
`store-profile.ts` fails naming any of those capabilities if it is ever
turned off; the API cannot enable them.

## Run and checks

```
bun run prebuild && bun run ios        # simulator
bun run ios:device                     # Release build on the phone
bun run typecheck && bun test
```
