# Jarvis for iPhone

The owner's one iPhone app (`com.denizlg24.jarvis`): a realtime voice screen that
puts generated views on screen, plus Authenticator, Settings, widgets, Live
Activities and App Intents. It replaces Dashboard, Hours and Voice; new work for
those goes here. Single-user copy rules apply. Expo SDK 58, `@repo/native-ui`,
wire types from `@repo/schemas`. The server half is `apps/web/lib/jarvis`.

## Voice

- The app cannot tell whether the socket is OpenAI or `apps/speech`: web returns
  the `url` and a short-lived key for a session it has already configured
  (instructions, tools, voice). Never configure a session or hold a provider key
  on the phone. The local engine sends no usage in `response.done`.
- Audio never crosses into JavaScript. `JarvisRealtime.swift` owns the socket and
  the audio engine; JS gets the other events as JSON. Send the key only in the
  `Authorization` header; adding the subprotocol form is refused.
- Barge-in is native because only native knows what was heard: it truncates the
  item at the audio actually played.
- Only one response is in flight. Function outputs all go in before one
  `response.create`, and `sayToJarvis` and speak-first wait for the current
  response and its tool round.
- Device tools are declared in `JARVIS_DEVICE_TOOLS` (`@repo/schemas`) and run in
  `features/jarvis/device-tools.ts`; everything else goes to `/jarvis/tools`. Tools
  run unasked because the owner is speaking; the instructions require a spoken
  confirmation before destructive or outward-facing ones.
- A drop reconnects into the same conversation a small number of times, then
  stops. `brief` and `alert` modes speak first and are read-only until he answers.
- Handled alert ids are remembered so a replayed tap never starts a session again.
- In the background use the last known location; never show a permission prompt.

## Wake-up

`JarvisBedside.swift` keeps the app alive with a silent audio loop until the wake
time; force-quitting kills it. An AlarmKit alarm is the backup and is cancelled
only once the brief connects. Losing the audio session posts
`jarvis.bedside.off`. This path has not been verified on a device.

## Views and old links

- There are no hand-built feature screens. A `JarvisView` renders through
  `features/views`; do not add cockpit pages.
- Widgets, intents, Spotlight and notifications still use the old paths
  (`/today`, `/money?view=…`, `/hours`), mapped by `features/views/legacy-links.ts`.
  `+native-intent` rewrites `hours://`. A new link needs a mapping.
- Widgets are fed by `features/sync/background-sync.tsx`, since no screen reads
  that data. The watchlist refreshes every 15 minutes because of the provider's
  hourly cap.

## Native

- `modules/jarvis-native/ios/Shared` is compiled into the pod and both extensions,
  `Intents` into the app and the widget extension. `JARVIS_EXTENSION` keeps
  ActivityKit writes out of the extensions.
- Buttons that change a Live Activity are `LiveActivityIntent`s, which run in the
  app's process, the only one ActivityKit lets change it.
- The device registration (`PUT /mobile/devices/:id`) replaces the whole body, so
  only `DeviceRegistrar` sends it. JS hands its part to `setPushRegistration`.
- Notification id prefixes have owners: `jarvis.`, `hours.` and `local.` (the
  dashboard plan). Each planner clears only its own.
- Expo modules compile from source (`usePrecompiledModules: false`).

## Shared by the owner's iPhone apps

- All of them sign in through `@repo/native-auth` on one `native` client, served
  by web's `/api/public/mobile-auth` from `MOBILE_OAUTH_CLIENT_ID`. The redirect is
  `<bundle id>:/oauth/callback` with one slash: the provider accepts only a
  reverse-domain scheme without an authority. A new app needs its redirect added
  to that client.
- Widgets and intents call the API from Swift, so the session lives in a shared
  keychain group and both sides re-read it before refreshing.
- Web pushes through `apps/web/lib/mobile-push.ts` with the team's APNs key.
  Requests carry `x-mobile-installation` so the phone that made a change is not
  push-started again. Dates in a pushed content state need care: ActivityKit
  decodes a JSON date as seconds since 2001, so instants are sent as Unix-second
  numbers.
- SDK 57 apps need `withSceneLifecycle` from `@repo/expo-ios-targets`, or the iOS
  27 SDK kills them at launch. SDK 58's template already has it.
- Xcode refuses the App Store Connect key for automatic provisioning. Device
  builds (`bun run ios:device`) sign through the Apple account in Xcode.
- An unsigned simulator build has no entitlements, so keychain and App Group calls
  fail; `bun run ios` signs and works.

## Release and checks

- `jarvis-ios.yml` uploads to TestFlight each night if the app changed, and on a
  manual run. It is pinned to the `xcode-27` runner because `macos-26` lacks that
  Xcode. PRs archive unsigned only when native inputs change (`jarvis-ios` in
  `scripts/ci/gates.ts`).
- Secrets are in the `jarvis-release` environment; set them with
  `bun apps/jarvis-mobile/scripts/setup-release-secrets.ts`. Without them the job
  exits green with a notice.
- App Group, Time Sensitive Notifications, WeatherKit and MusicKit are enabled in
  the developer portal by hand; the API cannot. `scripts/store-profile.ts` names
  any that is missing.
- `bun run typecheck && bun test`; `bun run prebuild` after a plugin or config
  change.
