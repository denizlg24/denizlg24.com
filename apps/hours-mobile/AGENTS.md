# Hours for iPhone

Superseded by `apps/jarvis-mobile`, which carries Hours with its widgets, Live
Activity and intents. CI does not build it; make changes there.

The code stays so an installed copy keeps working: web still pushes shift updates
to `hours` installs as well as `jarvis` ones (`apps/web/lib/mobile-push.ts`), and
its redirect stays on the shared sign-in client. `modules/hours-native/ios/Shared`
has diverged from Jarvis's copy, so do not port changes between them blindly.
Shared iPhone rules are in `apps/jarvis-mobile/AGENTS.md`.
