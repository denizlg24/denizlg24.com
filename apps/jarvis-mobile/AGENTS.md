# Jarvis for iPhone

One owner-only app (`com.denizlg24.jarvis`) replacing the Dashboard, Hours and
Voice apps. The app is J.A.R.V.I.S.: one voice screen that puts generated
views on screen instead of hand-built pages, plus Authenticator and Settings;
every widget, Live Activity and App Intent the three apps had still works.
Single-user copy rules apply.
`apps/hours-mobile` and `apps/voice-mobile` are superseded and no longer built by CI;
`apps/dashboard-mobile` was moved here (`git log --follow`).

## Voice

- **The socket may be OpenAI or the self-hosted speech service; the app
  cannot tell.** `/jarvis/session` returns whichever `url` and key web chose
  (see `apps/web/AGENTS.md`, Jarvis); `apps/speech` speaks the same Realtime
  events, so nothing below changes with it. On the local engine the voice
  picker's Kokoro voices (`bm_*`, …) apply and the OpenAI ones fall back to
  `bm_george`; `response.done` carries no usage, so nothing is reported.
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
  URLs, Shortcuts, clipboard, device status, views (`show_view`,
  `dismiss_view`, `pin_view`), wake-up, `look` (camera/screenshot/photo →
  an `input_image` item sent just before the turn's `response.create`),
  location and place reminders (native region monitoring, max 20, Always
  permission), `end_session`. Everything else is
  a server tool posted to `/jarvis/tools`: the primary MCP connector's compact
  surface (catalog tools), the in-app agent's built-ins (sandbox, runtime,
  `save_memory`) and `delegate_to_agent` (a background agent run; `wait`
  holds up to ~100 s), and `compose_view` (web's composer model, setting
  `jarvisViewModel`, fetches read-only through the catalog and returns a
  `view` with the tool result). Everything runs unasked: it is the owner speaking. The
  instructions require a spoken confirmation before destructive or
  outward-facing actions.
- **Turn flow.** When a response with function calls is done, outputs are
  sent as `function_call_output` items and one `response.create` follows
  once all of them are in. Only one response is ever in flight:
  `sayToJarvis` (view actions, legacy links) and speak-first defer their
  `response.create` until the current response and its tool round end.
  `end_session` hangs up after the reply finishes
  playing. A drop or the 60-minute session limit reconnects into the same
  conversation (the server recaps the last turns into the new instructions);
  a conversation idle for 15 minutes starts fresh.
- **Usage** is reported from each `response.done` to `/jarvis/usage`. A
  connected ChatGPT plan pays for sessions (logged at $0); without one,
  `OPENAI_API_KEY` does and `llm-service` prices it (`OPENAI_REALTIME_PRICING`).
- **Modes.** `talk` waits for him; `brief` (wake-up, `jarvis://brief`) and
  `alert` (`jarvis://listen?alert=<id>`) speak first, read-only until he
  answers. Web gathers the brief (4 s budget) and loads the alert; the phone
  sends device context (location, weather, battery; last-known fix only in
  the background, never a prompt). Urgent dashboard pushes create a
  `JarvisAlert` and carry the alert URL to jarvis installs; handled alert ids
  are remembered so a replayed tap never restarts a session.
- **Wake-up ("bedside").** `set_wakeup` stores the wake in the App Group and
  arms `JarvisBedside.swift`: a silent `.playAndRecord`/mixWithOthers loop
  keeps the app alive (locked or backgrounded is fine; force-quit is not),
  a wall-clock timer plays the wake song (MusicKit, chime fallback), and
  after `music_seconds` the brief session starts and pauses the music.
  AlarmKit backup at the later of +3 min and song+2 min, its second button
  is `OpenBriefIntent`; cancelled once the brief connects. A kill or lost
  audio session posts `jarvis.bedside.off`; launch re-arms a wake still
  ahead. None of this is verified on a device yet.
- **Ways in:** the home orb, `jarvis://listen`, `AskJarvisIntent`
  (Siri "Ask Jarvis", Shortcuts, Action Button) and the Ask Jarvis Control
  Center control. Intents set `jarvis.pendingURL`; `JarvisRuntime` takes it
  on foreground, as it does a tapped Spotlight result.
- **Background:** `UIBackgroundModes: audio` keeps a session going with the
  screen locked. Music keeps playing ducked under the conversation
  (`.duckOthers`).

## Stack

Expo SDK 58 (RN 0.88), expo-router (`src/app`): one root Stack, no tabs. `index` is
the Jarvis screen and the whole app; `authenticator`, `settings` and
`ai-connections` are pushed; `listen`, `brief` and `oauth/callback` stay.
TanStack Query (cache survives a launch), `@repo/native-ui`, `@repo/schemas`
for every response type.

- **Views, not screens.** The hand-built cockpit is gone; Jarvis puts a
  `JarvisView` on screen (`snapshot.view`) and `features/views` renders it
  natively (charts on `react-native-svg`). A view takes the main area with
  the orb shrunk to a live dot; pin/close sit on it. Pinned views
  (`api/jarvis-views.ts`) are a strip on the idle home: tap shows the stored
  view and re-composes it in the background, long-press refreshes, moves or
  unpins. A `say` action goes through `sayToJarvis`, which starts a session.
- **Old paths still land.** Widget taps, App Intents, Spotlight results and
  notification URLs carry the cockpit's paths (`/today`, `/money?view=…`,
  `/inbox/…`, `/more/…`, `/hours`); `+not-found` maps them in
  `features/views/legacy-links.ts` to the home plus a spoken request, or to
  Settings/Authenticator. `+native-intent` rewrites the Hours widgets'
  `hours://` to `/hours`.
- **Widgets are fed headless.** `features/sync/background-sync.tsx` mounts
  the writers no screen reads any more: `dashboard/today` → `setToday`
  (Today, board, next class, budget widgets; 15 min while active),
  first-watchlist quotes → `setWatchlist` (15 min, the provider's hourly cap),
  `HoursSync` (overview → Live Activity, reminders, clock actions),
  `NotificationsSync` (local plan from calendar/timetable/deadlines, push
  registration, taps) and `SpotlightSync` (notes, contacts, courses).
- Hours reminder thresholds live in Settings now, with the wake-up song and
  music length. The authenticator shows server-computed codes.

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
- Scene life cycle comes from the SDK 58 prebuild template (`SceneDelegate`),
  so `withSceneLifecycle` is not applied here; the SDK 57 apps still use it.
  Expo modules compile from source (`usePrecompiledModules: false`).

## Sign-in

`@repo/native-auth` on the "iPhone apps" native client, redirect
`com.denizlg24.jarvis:/oauth/callback` (added to
`auth_oauth_client.redirect_uris` by hand on 2026-12-05).

## Releases

`.github/workflows/jarvis-ios.yml` builds with Xcode 27.2 (iOS 27 SDK) on
the `xcode-27` runner, pinned: `macos-26` ships only Xcode 26.x. PRs typecheck and test, and archive
unsigned only when native inputs changed (gate `jarvis-ios` in
`scripts/ci/gates.ts`). Each night, if the app moved since the last run on
main, and on every manual run, it archives with App Store profiles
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
