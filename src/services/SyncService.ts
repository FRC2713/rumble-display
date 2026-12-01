/**
 * Scoring Table -> Schedule Display sync over ntfy.sh (free, no account).
 *
 * - The Scoring Table POSTs one small JSON message only when its state changes.
 * - Displays hold a single SSE connection; `since=latest` replays the most recent
 *   cached message on connect, so a display that joins late catches up immediately.
 * - Topics are public: anyone who knows the topic name could post to it.
 */

const NTFY = 'https://ntfy.sh'

/** Compact match: [r1, r2, g1, g2, b1, b2] plus optional ranks in the same order. */
export type CompactMatch = { t: string[]; rk?: (number | undefined)[] }

export type SyncState = {
  v: 1
  /** ms timestamp when the scoring table sent this */
  ts: number
  phase: 'quals' | 'elim-setup' | 'elims' | 'finals'
  qualIndex: number
  elimIndex: number
  finalsIndex: number
  finalsActive: boolean
  finalsMatchNumber: string
  hiddenTables: string[]
  /** Rankings in rank order (team number, or team name if no number). Omitted if too large. */
  rankings?: string[]
  elimMatches: CompactMatch[]
  finalsMatches: CompactMatch[]
}

/** Messages older than this are ignored (e.g. left over from a training run earlier in the day). */
const MAX_AGE_MS = 6 * 60 * 60 * 1000

export function topicFor(region: string, event: string): string {
  const slug = `${region}-${event}`.toLowerCase().replace(/[^a-z0-9_-]/g, '-')
  return `fll-rumble-display-${slug}`.slice(0, 64)
}

export async function publishState(topic: string, state: SyncState): Promise<void> {
  let body = JSON.stringify(state)
  // ntfy turns bodies over 4096 bytes into attachments; drop the rankings list if needed
  if (body.length > 3800) body = JSON.stringify({ ...state, rankings: undefined })
  const res = await fetch(`${NTFY}/${topic}`, { method: 'POST', body })
  if (!res.ok) throw new Error(`ntfy publish failed (${res.status})`)
}

export type SyncSubscription = { close: () => void }

export function subscribeState(
  topic: string,
  onState: (s: SyncState) => void,
  onConnectionChange: (connected: boolean) => void
): SyncSubscription {
  const es = new EventSource(`${NTFY}/${topic}/sse?since=latest`)
  // On (re)connect ntfy may replay several cached messages at once; only apply the newest
  let newest: SyncState | null = null
  let lastAppliedTs = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  es.onopen = () => onConnectionChange(true)
  es.onerror = () => onConnectionChange(false) // EventSource reconnects on its own
  es.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data)
      if (msg.event !== 'message' || !msg.message) return
      const state = JSON.parse(msg.message) as SyncState
      if (state.v !== 1 || Date.now() - state.ts > MAX_AGE_MS) return
      if (state.ts <= lastAppliedTs || (newest && state.ts < newest.ts)) return
      newest = state
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (newest) {
          lastAppliedTs = newest.ts
          onState(newest)
          newest = null
        }
      }, 250)
    } catch {
      // Ignore anything that isn't one of our messages
    }
  }
  return { close: () => { clearTimeout(timer); es.close() } }
}
