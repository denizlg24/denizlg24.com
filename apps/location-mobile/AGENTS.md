# Location for iPhone

The owner's location recorder (`com.denizlg24.location`). Single-user copy rules
apply. Not published: `bun run ios:device` installs it, and CI only builds it
unsigned (`personal-ios.yml`). Sign-in, scene life cycle and signing rules shared
by the iPhone apps are in `apps/jarvis-mobile/AGENTS.md`.

## Recording

- Capture and upload are Swift (`modules/location-native`) because iOS relaunches
  a terminated app for a location event without starting JavaScript.
  `LocationAppDelegate` recreates the location manager at launch to receive it.
- Arrivals are recorded always and come from three detectors that cover each
  other's misses: `CLVisit` (cheap, misses short stops), `ShopFences` (geofences
  around nearby shops with purchase history) and stops on an explored trail. Do
  not remove one as redundant.
- The trail is recorded only while Explore is on. Fixes from geofence probes and
  significant changes are never recorded.
- The exploration state lives in the App Group (`ExploreStore`); the app writes
  it, widgets only read it. Explore intents are `LiveActivityIntent`s because only
  the app's process can start location updates; starting from a widget while the
  app is closed needs "Always".
- Points queue on disk (`LocationQueue`) with ids minted on the phone, so resends
  are idempotent. A 400 drops that batch instead of blocking the queue.
- The keychain item and the queue stay readable after first unlock, because
  uploads run while the phone is locked.

## The in-store message

- `apps/web/lib/location-insight.ts` judges each arrival once, claimed on the row
  before any work, whichever detector sent it. Code computes every figure; the
  model only decides whether to notify and words it, and silence is the default.
- `apps/web/lib/location-brief.ts` picks the shop: one with purchase history beats
  a nearer one without. A purchase belongs to the merchant word of its card
  descriptor, never to any matching word, or a place sharing a branch name matches
  the wrong shop. `ShopFences.swift` mirrors this matching; change both together.

## Checks

`bun run typecheck && bun test`, then `bun run prebuild` and an unsigned
`xcodebuild` of the `Location` scheme for the simulator.
