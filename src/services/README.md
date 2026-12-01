# Services

## NexusLoader

Reads event data from the Firebase Realtime Database behind fll.nexus via its public REST API
(`https://nexus-fll-prod-default-rtdb.firebaseio.com/regions/{region}/events/{event}/...json`).
Only called on button presses.

- `loadEvent(key)` - 3 GETs: `teams`, `games/sessions`, `games/config` → team map, schedule, match cycle time
- `loadRankings(key)` - 2 GETs: `teams` (scores), `settings/leaderboard` → rankings in Nexus leaderboard order
- `parseEventPath(input)` - accepts `/region/<region>/event/<event>`, a full fll.nexus URL, or `<region>/<event>`

Match times follow Nexus: only some sessions store a time; each later session is the previous time plus
the cycle time `(duration + resetDuration) / ceil(count / maxConcurrentCount)` from `games/config`.

## SyncService

Scoring Table → Display Matches sync over [ntfy.sh](https://ntfy.sh) (free, no account).

- The Scoring Table POSTs a small JSON state (~1 KB max) only when something displays show changes,
  debounced 1 s, plus a heartbeat every 8 min of inactivity.
- Displays subscribe over SSE (`since=latest` replays the most recent message on connect) and reconnect
  with backoff if ntfy returns an error.
- Topic: `fll-rumble-display-<region>-<event>`. Messages older than 6 h are ignored.

## EliminationMatchGenerator

Builds the 5 elimination matches from rankings (fixed seeding: 1/30/2/29/3/28, 4/27/5/26/6/25, ...) and
creates the empty finals matches.

## TeamLoader

- `getTeamDisplay(teamNumber, teamMap)` - team name if known, otherwise `#<team-number>`
