# Sobra for iPhone and Android

Client of `apps/sobra`'s `/api/v1` (`com.denizlg24.sobra`), Expo SDK 57. Family
members use it: plain words, labels and not sentences, one-line empty states with
their action. Wire types come from `@repo/schemas/sobra`; never keep a second copy
of a money rule here, the server works out every figure.

## Look

- Tokens and type are in `src/ui/theme.ts`, light and dark. Hairlines and type: no
  cards, shadows, eyebrow labels, tracked capitals or glyphs used as icons. A filled
  block means something waits on the person.
- Weight comes from the font family (`weight` on `Text`), never `fontWeight`, which
  Android fakes.
- `column` (tabular figures) is only for amounts that line up in a list.
- `primary` is "now", `before` is an earlier month, `over` is over budget or needs
  the person. Charts and meters keep to that.
- Every `Text` size has a ceiling for the phone's text size; check a new layout at
  the largest one.

## Navigation

- `(overview,spending,budgets,accounts,family)` gives every tab its own copy of the
  detail screens, so back returns to where the person was. A tab's own first screen
  sits in that tab's folder. Forms are modals in the root stack.
- Paths match the web's: the server puts them in alerts (`/budgets/{id}`,
  `/budgets/bills`, `/accounts`). Rename one there and here together.
- `+native-intent.tsx` swallows the sign-in link that Android delivers twice, once to
  the browser session and once to the router.
- Banks are connected and renewed on the website only, where the guide is
  (`openWebsite`). Do not add a way to do it here.

## Data

- The server answers a write first and reworks totals after. Every mutation ends in
  `refreshAll()`, which reads again now and twice more.
- A 401 signs out. Offline never does: what was read stays up and the tab bar says
  "No connection".
- Money is typed as "12,50" or "12.50"; go through `parseMoney` and use a decimal pad.
- `lib/polyfills.ts` must stay the first import of the root layout: the auth SDK needs
  browser APIs Hermes lacks.

## Push

- Ask only once a bank is connected or from Settings, never at launch. The token
  is sent again on every launch, and forgotten before signing out.
- The Android channel is `default`, the id the server sends.
- `SOBRA_GOOGLE_SERVICES_FILE` is the path to `google-services.json`. Without it the
  Android app builds but cannot be reached by push. CI writes it from the repository
  variable `SOBRA_GOOGLE_SERVICES_B64`.
- `SOBRA_IOS_APS_ENVIRONMENT=production` for TestFlight and the App Store; anything
  else registers the phone with Apple's sandbox.

## Running

- `just sobra` starts the server, then `EXPO_PUBLIC_API_URL=http://localhost:3018 bun
  run ios`. Android also needs `adb reverse` for 3018. The
  URL is fixed when the bundle is made.
- `ios/` and `android/` are generated and never committed. `bun run icons` redraws the
  assets.
- Typecheck with `bunx turbo typecheck --filter=sobra-mobile`, which builds the auth
  SDK first.

## Releasing

- `just bump sobra <level>`, describe it in `CHANGELOG.md`, merge. `sobra-mobile.yml`
  uploads to TestFlight and publishes the APK that `/android` on the website serves.
- The profile in `SOBRA_IOS_PROFILE` names the distribution certificate, which Macros
  and Jarvis sign with too. Replace both when that certificate does.
- **The Android key cannot be replaced**: phones refuse an update signed with another.
