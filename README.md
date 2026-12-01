# rumble-display

Match schedule display for FIRST LEGO League events, hosted on GitHub Pages.

## How it works

1. On the setup page, enter the event's [fll.nexus](https://fll.nexus) path (e.g. `/region/massachusetts/event/melrose`), pick a **User Type**, and press **Start**.
   - The team list and robot-game schedule are read from Nexus once, when Start is pressed.
2. User types:
   - **Scoring Table**: the one computer that runs the event. Advances matches, moves between qualifying, rankings, elimination and finals via the timeline sidebar, and broadcasts its state.
   - **Display Matches**: pit/audience screens. They follow the Scoring Table; if they haven't heard from it for 15 minutes, they pick the match by the schedule's posted times.
   - **Ranking Display**: links to the live Nexus leaderboard.
3. At eliminations, the Scoring Table pulls rankings from the Nexus leaderboard.

Press **Esc** anywhere for the in-app How To guide.

## External services

| Service | Used for | Traffic |
|---|---|---|
| Nexus Firebase Realtime Database (public REST) | Teams, schedule, match cycle time, rankings | A few small GETs per button press |
| [ntfy.sh](https://ntfy.sh) (free, no account) | Scoring Table → Display Matches sync | One POST per visible state change + an 8-min heartbeat; one SSE connection per display |

ntfy topics are public: anyone who knows the topic name (`fll-rumble-display-<region>-<event>`) can read or post to it.

## Development

```sh
npm install
npm run dev     # local dev server
npm run build   # type-check + production build to dist/
npm run lint
```

Pushing to `main` builds and deploys to GitHub Pages (`.github/workflows/deploy.yml`).
