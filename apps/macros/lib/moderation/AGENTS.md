# Moderation

A food created with a barcode joins the shared nutrition catalogue, which makes
it user-generated content under App Review guideline 1.2. The owner's console is
`apps/macros-admin`.

- Macros knows who contributed a food; the nutrition API never does.
  `food_contributions` is the only link and goes away with the account.
- `createCustomFood` shares a food only if the contributor is unrestricted and
  `screenSharedFoodText` (`@repo/macros-core/content-filter`) passes. Otherwise
  the food is created privately and the response says `sharingWithheld`: a
  false positive costs sharing, never the user's food.
- Removal lives in the nutrition API (`removed_at`), distinct from
  `quarantined`: the food leaves search and barcode lookup, OpenFoodFacts cannot
  re-import it and the barcode cannot be contributed again. It stays readable by
  id because logs refer to it.
- `NUTRITION_MODERATION_TOKEN` must be equal on `nutrition` and `macros`, or
  every takedown fails with 403.
- Three open reports for harm hide a food for everyone (`policy.ts`) until
  review; dismissing the case restores it. Reporters, and anyone who hid the
  contributor, stop seeing it at once, so every new search or barcode path must
  filter through `hiddenItemIdsFor`.
- `/api/admin/*` accepts only deniz auth superuser user tokens for the `macros`
  resource (`lib/api/moderator.ts`). Macros accounts and machine tokens are
  refused.
- The console sees contributors as an HMAC alias keyed by
  `MACROS_BETTER_AUTH_SECRET`; rotating that secret changes every alias. The
  email appears only through the contact action, which is audited.
- Suspension deletes the account's sessions, the session-create hook in
  `lib/auth.ts` refuses new ones, and `getRequiredSession` answers 403 for one
  minted in between. Keep all three.
