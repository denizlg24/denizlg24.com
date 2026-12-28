# Macros for iPhone and Android

The only client for `apps/macros`: an iOS app on the App Store and an Android
APK built from the same code and installed by hand. iOS is the design target;
Android gets fallbacks. Expo SDK 57, expo-router (`src/app`, thin route files
over `src/features`), TanStack Query persisted per user, Better Auth through
`@better-auth/expo`.

| Area | File |
|---|---|
| Primitives, sheets, keyboard, icons, Android fallbacks, look | `src/ui/AGENTS.md` |
| Adding and logging food, the plate, search, the pending-log ledger | `src/features/add-food/AGENTS.md` |
| Kitchen, pantry, recipe editor | `src/features/kitchen/AGENTS.md` |
| Home and Lock Screen widgets | `widgets/AGENTS.md` |
| Wire contract and versions | `apps/macros/API.md` |

Macros is multi-user: onboarding copy, plain labels and helpful empty states are
expected, kept short. Do not add a dependency without a reason that survives
review.

## Contracts

- Every request and response type comes from `@repo/schemas/macros`; never
  declare a wire type here. Bodies with defaults are typed
  `z.input<typeof schema>`. Domain maths comes from `@repo/macros-core/*`.
- Feature requests, uploads and relative private images go through
  `versionedMacrosApiPath`. Better Auth, static artwork and presigned URLs keep
  their own paths.
- Refresh food data or artwork by bumping `MACROS_CACHE_VERSIONS`
  (`packages/schemas/src/macros/cache-versions.ts`). Never bump
  `PERSIST_BUSTER` for content: it also deletes queued offline writes.
- `@better-auth/expo` rewrites relative callback URLs into `macros://` links, so
  auth callbacks are absolute web URLs under `/register/*`.
- Camera and picker files upload with `expo-file-system`'s `File#upload`, not
  `FormData`. A request that bypasses `api()` but carries the session must call
  `reportUnauthorized()` on a 401.

## Data

- Query keys start with their domain so it can be invalidated by prefix. After
  anything that changes what was eaten call `invalidateAfterLogging`; after
  weigh-ins, `invalidateAfterWeighIn` (`src/api/keys.ts`).
- An offline-safe write needs three things: a standalone mutation function, a
  default registered in `lib/query-client.ts`, and an idempotency key stamped
  into the variables before queueing (a key minted inside the function changes
  on every replay).
- A write refused after its screen is gone goes to `recordFailedWrite`
  (`lib/failed-writes.ts`). A hook-level `onError` overrides the registered
  default, so only replays reach that list unless the screen reports itself.
- `isPaused` does not mean offline: a write queued behind another in its scope is
  paused too. Offline copy also checks `useOnline()`.
- Never remove `notifyManager.setScheduler(queueMicrotask)` in
  `lib/query-client.ts`: timers stall in the add-food hub, and without it results
  that have arrived never render.
- The food log is time-based. Entries are placed by `eatenAt`; the app never
  shows or sends breakfast, lunch, dinner or snack. Copy, duplicate, move and
  saved-meal logging take the time in one request, never as follow-up patches.
- "Today" is the profile's timezone (`useToday`, `lib/day.ts`). The server stores
  kg and kcal; convert at the edges with `lib/format.ts`.
- `features/activity` is movement; `features/log/activity-screen.tsx` is the
  food-log calendar. Movement goes through `@repo/macros-core/activity`: manual
  values override imports per metric, sources are never summed, missing is null
  and not zero, and active energy never changes calorie targets.

## Notifications and HealthKit

- Reminders are dated one-offs planned at most 14 days ahead by `planReminders`,
  within iOS's 64-request cap. Never use a repeating trigger: it cannot skip a
  day already done.
- HealthKit (`modules/macros-health`) is null outside a native iOS build; gate on
  `healthAvailable()`. Samples written back carry a sync identifier and version
  so a day's total is replaced, not added.
- Android has no HealthKit, Health Connect or push. Its reminders are local and
  inexact.

## Native projects

- `ios/` and `android/` are generated and never committed. Configuration goes in
  `app.config.ts` and `plugins/`, which are CommonJS because Expo requires local
  plugins as plain JavaScript. Run `bun run prebuild` or
  `bun run prebuild:android` after changing either (Android needs JDK 17).
- The iOS 27 SDK kills an app without the UIScene life cycle at launch.
  `plugins/with-scene-lifecycle.js` adds it to Expo 57's template and throws at
  prebuild once the template changes shape; that is the signal to delete it and
  its copy in `packages/expo-ios-targets`.
- React comes from the root `overrides`, not the version Expo 57 pins, so
  `expo install --check` flags it. Do not lower the root override to satisfy it.
- `tsconfig.json` sets `types: []` so app code cannot use Bun's globals on
  Hermes. Tests cover pure modules only, with Bun's types from
  `tsconfig.test.json`.

## Running and checks

- `just macros app` runs the simulator build against `just macros web` on this
  Mac, whose database is production. Expo Go only signs in against `next dev`.
- `bun run typecheck && bun test`, then `bunx expo export --platform ios` and
  `--platform android` for the bundles.

## Release

`.github/workflows/macros-mobile.yml`: PRs build unsigned, and a version bump on
`main` (`bun run bump:macros`) starts the release jobs, which wait for approval of
the `macros-release` environment.

- Signing secrets are environment secrets of `macros-release`, never repository
  secrets, which the ungated PR builds could read. A release job with a missing
  secret exits green with a notice, so check that it really published.
- Bump the version for every release. The Android version code is the run number.
- Never rotate the keystore behind `MACROS_ANDROID_*`: Android refuses an update
  signed with another key.
- iOS signs the app and the widget extension with separate profiles
  (`SIGNING_TARGETS`, `scripts/app-store-connect.ts`). A new entitlement also
  needs `scripts/ios-entitlements.ts` and the capability on the App ID.
- Releases are never "latest": the Envoy CLI's updater reads this repository's
  latest release.
