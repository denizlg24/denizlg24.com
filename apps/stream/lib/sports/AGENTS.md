# Sports

- Two schedules merge here: public fixtures (`fixtures.ts`, whose feeds are free
  for personal use with the credit at the foot of `/sports`; keep it) and the
  provider's, which adds streams and live state. `match.ts` pairs them by sport,
  both team names and start time. Fix a pair that fails on spelling with an alias
  in `names.ts`, not a looser match. A provider match without a fixture is still
  listed.
- `source.ts` is the only file that knows how the provider is reached.
  `provider.ts` caches it, keeps the last good answer for ten minutes and drops
  malformed matches one at a time.
- `real_url` reaches only the event page and `/api/v1/sports/:id`, never the list.
  Its links expire, so never cache the watch answer.
- Channels (`isChannel`) have no teams, are never paired with fixtures, and take
  their id from the name so a link outlives the provider's id.
- The website, phone and TV read the same `sportsListing` and `sportsWatch`.
  Grouping and waiting messages are shared in `@repo/schemas/stream/sports`.
- With `STREAM_RELAY_URL` and `STREAM_RELAY_TOKEN` set, the website plays a match
  over WebRTC from `apps/stream-relay`; phone and TV do not use it. Viewers outside
  the network need the TURN settings.
- `LivePlayer` (`@repo/stream-player`) uses hls.js except in Safari, where AirPlay
  needs the native player.
- `STREAM_SPORTS_SAMPLE=1` under `next dev` fakes a provider from real fixtures.
