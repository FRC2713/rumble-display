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
  const body = JSON.stringify(state) // ~1 KB max; ntfy turns bodies over 4096 bytes into attachments
  const res = await fetch(`${NTFY}/${topic}`, { method: 'POST', body })
  if (!res.ok) throw new Error(`ntfy publish failed (${res.status})`)
}

export type SyncSubscription = { close: () => void }

export function subscribeState(
  topic: string,
  onState: (s: SyncState) => void,
  onConnectionChange: (connected: boolean) => void
): SyncSubscription {
  // On (re)connect ntfy may replay several cached messages at once; only apply the newest
  let newest: SyncState | null = null
  let lastAppliedTs = 0
  let applyTimer: ReturnType<typeof setTimeout> | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let retryDelay = 5000
  let closed = false
  let es: EventSource | null = null

  const connect = () => {
    es = new EventSource(`${NTFY}/${topic}/sse?since=latest`)
    es.onopen = () => {
      retryDelay = 5000
      onConnectionChange(true)
    }
    es.onerror = () => {
      onConnectionChange(false)
      // Network blips: EventSource retries by itself. HTTP errors (e.g. 429 rate limit): it gives up
      // for good, so reconnect ourselves with backoff (5s, 10s, 20s ... up to 2 min) to stay gentle on ntfy.
      if (es && es.readyState === EventSource.CLOSED && !closed) {
        clearTimeout(retryTimer)
        retryTimer = setTimeout(connect, retryDelay)
        retryDelay = Math.min(retryDelay * 2, 120000)
      }
    }
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data)
        if (msg.event !== 'message' || !msg.message) return
        const state = JSON.parse(msg.message) as SyncState
        if (state.v !== 1 || Date.now() - state.ts > MAX_AGE_MS) return
        if (state.ts <= lastAppliedTs || (newest && state.ts < newest.ts)) return
        newest = state
        clearTimeout(applyTimer)
        applyTimer = setTimeout(() => {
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
  }

  connect()
  return {
    close: () => {
      closed = true
      clearTimeout(applyTimer)
      clearTimeout(retryTimer)
      es?.close()
    }
  }
}
