import type { Match } from '../types/Match'
import type { TeamRanking } from '../components/RankingsTable'

/**
 * Reads event data from the Firebase Realtime Database that backs fll.nexus,
 * using its public REST API (one GET per node, only on button presses).
 *
 * DB layout (mirrors what the fll.nexus front end reads):
 *   regions/{region}/events/{event}/teams/{teamNumber}  -> { name, scores, practiceScores }
 *   regions/{region}/events/{event}/games/sessions       -> push-keyed { teams: [null,R1,R2,G1,G2,B1,B2], time? }
 *   regions/{region}/events/{event}/games/config         -> { count, duration, resetDuration, maxConcurrentCount }
 *   regions/{region}/events/{event}/settings/leaderboard -> "average" | (anything else = best score)
 */

const DB_URL = 'https://nexus-fll-prod-default-rtdb.firebaseio.com'

export type EventKey = { region: string; event: string }

/** A robot-game session as stored in Nexus, plus its absolute start time (ms) if one could be computed. */
export type NexusSession = { teams: string[]; time?: number; isSession: boolean }

export type NexusEventData = {
  teams: Map<string, string>
  sessions: NexusSession[]
  /** Cycle time in ms from Nexus games/config, or null if Nexus has no config for this event. */
  cycleMs: number | null
}

/**
 * Accepts "/region/massachusetts/event/melrose", "https://fll.nexus/region/massachusetts/event/melrose/schedule",
 * or the short "massachusetts/melrose" form.
 */
export function parseEventPath(input: string): EventKey | null {
  const s = input.trim().replace(/^https?:\/\/[^/]+/i, '')
  const long = s.match(/region\/([^/?#\s]+)\/event\/([^/?#\s]+)/i)
  if (long) return { region: decodeURIComponent(long[1]), event: decodeURIComponent(long[2]) }
  const short = s.match(/^\/?([^/?#\s]+)\/([^/?#\s]+)\/?$/)
  if (short) return { region: decodeURIComponent(short[1]), event: decodeURIComponent(short[2]) }
  return null
}

export function nexusPageUrl(key: EventKey, page = ''): string {
  return `https://fll.nexus/region/${encodeURIComponent(key.region)}/event/${encodeURIComponent(key.event)}${page ? '/' + page : ''}`
}

/** Firebase returns arrays (with null holes) for 0..n integer keys, otherwise objects. Normalize to ordered values. */
function toList<T>(v: unknown): (T | null)[] {
  if (!v) return []
  if (Array.isArray(v)) return v as (T | null)[]
  if (typeof v === 'object') {
    const obj = v as Record<string, T>
    const out: (T | null)[] = []
    // Integer keys -> positional; otherwise key order (Firebase push IDs sort chronologically)
    const keys = Object.keys(obj)
    if (keys.every(k => /^\d+$/.test(k))) {
      for (const k of keys) out[+k] = obj[k]
      return out
    }
    return keys.sort().map(k => obj[k])
  }
  return []
}

function scoresOf(v: unknown): number[] {
  return toList<number>(v).filter((x): x is number => typeof x === 'number')
}

/** Same formula fll.nexus uses for robot-game cycle time. Returns null if Nexus has no config. */
export function parseCycleMs(config: unknown): number | null {
  if (!config || typeof config !== 'object') return null
  const c = config as Record<string, number | undefined>
  if (!c.duration && !c.resetDuration) return null
  const count = c.count || 4
  const duration = c.duration || 1000 * 60 * 2.5
  const resetDuration = c.resetDuration || 1000 * 60 * 7.5
  const maxConcurrent = c.maxConcurrentCount || count
  return (duration + resetDuration) / (maxConcurrent ? Math.ceil(count / maxConcurrent) : 1)
}

export function parseTeams(raw: unknown): Map<string, string> {
  const map = new Map<string, string>()
  if (!raw || typeof raw !== 'object') return map
  const numbers = Object.keys(raw as object).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  for (const num of numbers) {
    const t = (raw as Record<string, { name?: string } | null>)[num]
    if (t) map.set(num, t.name || '')
  }
  return map
}

/** Raw sessions in Nexus order. Times are filled in later by computeSessionTimes (cycle may come from the user). */
export function parseSessions(raw: unknown): NexusSession[] {
  return toList<{ teams?: unknown; time?: number; session?: boolean }>(raw)
    .filter((s): s is { teams?: unknown; time?: number; session?: boolean } => !!s)
    .map(s => ({
      teams: toList<string>(s.teams).map(t => (t == null ? '' : String(t))),
      time: typeof s.time === 'number' ? s.time : undefined,
      isSession: s.session !== false
    }))
}

/**
 * Nexus only stores explicit times on some sessions (usually the first);
 * every later session is the previous time + one cycle, until another explicit time resets it.
 */
export function computeSessionTimes(sessions: NexusSession[], cycleMs: number): (number | undefined)[] {
  let t: number | undefined
  return sessions.map(s => {
    if (t !== undefined) t += cycleMs
    if (s.time !== undefined) t = s.time
    return t
  })
}

/** Convert Nexus sessions to the app's Match objects (match number = order in the schedule). */
export function sessionsToMatches(sessions: NexusSession[], times: (number | undefined)[]): Match[] {
  const matches: Match[] = []
  sessions.forEach((s, i) => {
    if (!s.isSession) return
    const tm = s.teams
    const time = times[i]
    matches.push({
      number: matches.length + 1,
      time: time !== undefined
        ? new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
        : undefined,
      r1: tm[1] || '',
      r2: tm[2] || '',
      g1: tm[3] || '',
      g2: tm[4] || '',
      b1: tm[5] || '',
      b2: tm[6] || ''
    })
  })
  return matches
}

/** Start-of-match times (ms) aligned with sessionsToMatches output. */
export function matchTimes(sessions: NexusSession[], times: (number | undefined)[]): (number | undefined)[] {
  return sessions.map((s, i) => (s.isSession ? times[i] : null)).filter((t): t is number | undefined => t !== null)
}

/**
 * Same ranking fll.nexus shows on /leaderboard: best score, then next best (or average if configured).
 * Ties share a Nexus rank, but the app needs unique 1..N ranks, so ties keep Nexus order.
 * Teams with no scores are placed after ranked teams (in team-number order).
 */
export function computeRankings(rawTeams: unknown, leaderboardSetting: unknown): { rankings: TeamRanking[]; unscored: number } {
  if (!rawTeams || typeof rawTeams !== 'object') return { rankings: [], unscored: 0 }
  const teams = Object.entries(rawTeams as Record<string, { name?: string; scores?: unknown } | null>)
    .filter(([, t]) => !!t)
    .map(([num, t]) => ({ num, name: t!.name || '', scores: scoresOf(t!.scores).sort((a, b) => b - a) }))
    .sort((a, b) => a.num.localeCompare(b.num, undefined, { numeric: true }))

  const avg = (s: number[]) => s.reduce((x, y) => x + y, 0) / s.length
  teams.sort((a, b) => {
    if (a.scores.length && !b.scores.length) return -1
    if (!a.scores.length && b.scores.length) return 1
    if (!a.scores.length) return 0
    if (leaderboardSetting === 'average') return avg(b.scores) - avg(a.scores)
    for (let i = 0; i < Math.max(a.scores.length, b.scores.length); i++) {
      if (a.scores[i] !== b.scores[i]) return (b.scores[i] ?? -Infinity) - (a.scores[i] ?? -Infinity)
    }
    return 0
  })

  return {
    rankings: teams.map((t, i) => ({ rank: i + 1, teamName: t.name, teamNumber: t.num })),
    unscored: teams.filter(t => !t.scores.length).length
  }
}

async function getJson(key: EventKey, path: string): Promise<unknown> {
  const url = `${DB_URL}/regions/${encodeURIComponent(key.region)}/events/${encodeURIComponent(key.event)}/${path}.json`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Nexus request failed (${res.status}) for ${path}`)
  return res.json()
}

export class NexusLoader {
  /** 3 GETs: team list, robot-game schedule, robot-game config. */
  static async loadEvent(key: EventKey): Promise<NexusEventData> {
    const [rawTeams, rawSessions, rawConfig] = await Promise.all([
      getJson(key, 'teams'),
      getJson(key, 'games/sessions'),
      getJson(key, 'games/config').catch(() => null)
    ])
    if (!rawTeams && !rawSessions) {
      throw new Error(`No event found at ${nexusPageUrl(key)}`)
    }
    return {
      teams: parseTeams(rawTeams),
      sessions: parseSessions(rawSessions),
      cycleMs: parseCycleMs(rawConfig)
    }
  }

  /** 2 GETs: team scores + leaderboard setting. */
  static async loadRankings(key: EventKey): Promise<{ rankings: TeamRanking[]; unscored: number }> {
    const [rawTeams, setting] = await Promise.all([
      getJson(key, 'teams'),
      getJson(key, 'settings/leaderboard').catch(() => null)
    ])
    return computeRankings(rawTeams, setting)
  }
}
