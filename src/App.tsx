import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import './App.css'
import {
  AnimationScheduler,
  PausableTimeout,
  TableSpinAnimation,
  OnDeckJiggleAnimation,
  ConfettiAnimation,
  type ConfettiParticle
} from './animations'
import type { Match } from './types/Match'
import { TeamLoader } from './services/TeamLoader'
import { EliminationMatchGenerator } from './services/EliminationMatchGenerator'
import { RankingsTable, type TeamRanking } from './components/RankingsTable'
import { HowToDialog } from './components/HowToDialog'
import { TypedText } from './components/TypedText'
import {
  NexusLoader,
  parseEventPath,
  nexusPageUrl,
  computeSessionTimes,
  sessionsToMatches,
  matchTimes,
  type EventKey,
  type NexusSession
} from './services/NexusLoader'
import { topicFor, publishState, subscribeState, type SyncState, type CompactMatch } from './services/SyncService'

type UserType = 'match' | 'ranking' | 'scoring'

const storage = {
  get: (k: string): string | null => { try { return localStorage.getItem(k) } catch { return null } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* storage unavailable */ } }
}

const toCompact = (m: Match): CompactMatch => ({
  t: [m.r1, m.r2, m.g1, m.g2, m.b1, m.b2],
  rk: m.r1Rank !== undefined ? [m.r1Rank, m.r2Rank, m.g1Rank, m.g2Rank, m.b1Rank, m.b2Rank] : undefined
})

const fromCompact = (c: CompactMatch, number: number): Match => ({
  number,
  r1: c.t[0] || '', r2: c.t[1] || '', g1: c.t[2] || '', g2: c.t[3] || '', b1: c.t[4] || '', b2: c.t[5] || '',
  ...(c.rk ? { r1Rank: c.rk[0], r2Rank: c.rk[1], g1Rank: c.rk[2], g2Rank: c.rk[3], b1Rank: c.rk[4], b2Rank: c.rk[5] } : {})
})

// Event-eve notice: shown for the 24 hours before setup starts (Sat Dec 5, 2026, 5:30 AM Eastern)
const EVENT_SETUP_START = Date.parse('2026-12-05T05:30:00-05:00')
const EVENT_NOTICE_FROM = EVENT_SETUP_START - 24 * 60 * 60 * 1000

const emptyRankings = (): TeamRanking[] =>
  Array.from({ length: 30 }, (_, i) => ({ rank: i + 1, teamName: '', teamNumber: '' }))

const minutesOfDay = (d: Date) => d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60

/** Parse "9:00 AM", "9:00am", or "13:10" into minutes after midnight. */
const parseTimeOfDay = (s?: string): number | undefined => {
  const m = s?.trim().match(/^(\d{1,2}):(\d{2})\s*([AaPp][Mm])?$/)
  if (!m) return undefined
  let h = parseInt(m[1]) % (m[3] ? 12 : 24)
  if (m[3]?.toLowerCase() === 'pm') h += 12
  return h * 60 + parseInt(m[2])
}

const formatAgo = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago`
}

function App() {
  const [matches, setMatches] = useState<Match[]>([])
  const [currentIndex, setCurrentIndex] = useState<number>(0)
  const [startMatchInput, setStartMatchInput] = useState<string>('')
  const [isPulsing, setIsPulsing] = useState<boolean>(false)
  const [spinningTableIndex, setSpinningTableIndex] = useState<number>(-1)
  const [jigglingOnDeckIndex, setJigglingOnDeckIndex] = useState<number>(-1)
  const [confettiParticles, setConfettiParticles] = useState<ConfettiParticle[]>([])
  const animationFrameRef = useRef<number | undefined>(undefined)
  const lastTimeRef = useRef<number>(0)

  const [tableSpinInterval, setTableSpinInterval] = useState<number>(30)
  const [onDeckJiggleInterval, setOnDeckJiggleInterval] = useState<number>(30)
  const [pulseDuration, setPulseDuration] = useState<number>(3)
  const [tableSpinEnabled, setTableSpinEnabled] = useState<boolean>(true)
  const [onDeckJiggleEnabled, setOnDeckJiggleEnabled] = useState<boolean>(true)
  const [pulseEnabled, setPulseEnabled] = useState<boolean>(true)
  const [isLoading, setIsLoading] = useState<boolean>(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [teamNames, setTeamNames] = useState<Map<string, string>>(new Map())
  // Team label mode: 'both' shows names, switching to numbers for bothNumbersSeconds every bothNamesSeconds
  const [teamLabelMode, setTeamLabelMode] = useState<'both' | 'names' | 'numbers'>('both')
  const [bothNamesSeconds, setBothNamesSeconds] = useState<number>(60)
  const [bothNumbersSeconds, setBothNumbersSeconds] = useState<number>(12)
  const [bothShowingNumbers, setBothShowingNumbers] = useState<boolean>(false)
  const [labelSwitchSeconds, setLabelSwitchSeconds] = useState<number>(0.5)
  // Keep the table spin and the names/numbers typing from overlapping:
  // each one's timer is paused while the other animation is running.
  const [isTyping, setIsTyping] = useState<boolean>(false)
  const isTypingRef = useRef(false)
  const typingEndsAtRef = useRef(0)
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const isSpinningRef = useRef(false)
  const spinBusyUntilRef = useRef(0)
  const spinSchedulerRef = useRef<AnimationScheduler | null>(null)
  const bothTimerRef = useRef<PausableTimeout | null>(null)
  const prevUseTeamNamesRef = useRef<boolean | null>(null)
  const useTeamNames = teamLabelMode === 'names' || (teamLabelMode === 'both' && !bothShowingNumbers)
  const [isEliminationMode, setIsEliminationMode] = useState<boolean>(false)
  const [eliminationPhase, setEliminationPhase] = useState<'setup' | 'matches' | 'finals'>('setup')
  const [rankings, setRankings] = useState<TeamRanking[]>(emptyRankings)
  const [eliminationMatches, setEliminationMatches] = useState<Match[]>([])
  const [eliminationCurrentIndex, setEliminationCurrentIndex] = useState<number>(0)
  const [finalsMatches, setFinalsMatches] = useState<Match[]>(
    EliminationMatchGenerator.createFinalsMatches()
  )
  const [finalsCurrentIndex, setFinalsCurrentIndex] = useState<number>(0)
  const [finalsInActiveMode, setFinalsInActiveMode] = useState<boolean>(false)
  const [finalsMatchNumber, setFinalsMatchNumber] = useState<string>('')
  const [hiddenTables, setHiddenTables] = useState<Set<string>>(new Set())
  const [preservedMatches, setPreservedMatches] = useState<Match[]>([])
  const [preservedIndex, setPreservedIndex] = useState<number>(0)
  const [showAdvancedOptions, setShowAdvancedOptions] = useState<boolean>(false)

  // ======= Nexus / User Type / Sync state =======
  const [eventPathInput, setEventPathInput] = useState<string>(() => storage.get('eventPath') || '/region/massachusetts/event/melrose')
  const [userType, setUserType] = useState<UserType>(() => {
    const saved = storage.get('userType')
    return saved === 'ranking' || saved === 'scoring' ? saved : 'match' // 'schedule' was the old name
  })
  const [eventKey, setEventKey] = useState<EventKey | null>(null)
  const [nexusSessions, setNexusSessions] = useState<NexusSession[]>([])
  const [nexusCycleMs, setNexusCycleMs] = useState<number | null>(null)
  const [manualCycleMin, setManualCycleMin] = useState<number>(() => parseFloat(storage.get('manualCycleMin') || '') || 10)
  const [nexusStatus, setNexusStatus] = useState<{ state: 'idle' | 'loading' | 'ok' | 'error'; at?: number; message?: string }>({ state: 'idle' })
  const [showRankingPopup, setShowRankingPopup] = useState<boolean>(false)
  const [showHowTo, setShowHowTo] = useState<boolean>(false)
  const [showScoringWarning, setShowScoringWarning] = useState<boolean>(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => storage.get('sidebarCollapsed') === '1')
  const [showResetConfirm, setShowResetConfirm] = useState<boolean>(false)
  const [sessionStarted, setSessionStarted] = useState<boolean>(false)
  const [syncConnected, setSyncConnected] = useState<boolean>(false)
  const [lastRemoteAt, setLastRemoteAt] = useState<number | null>(null)
  const [lastPublishAt, setLastPublishAt] = useState<number | null>(null)
  const [publishError, setPublishError] = useState<string | null>(null)
  const [now, setNow] = useState<number>(() => Date.now())
  const qualsRef = useRef<Match[]>([])
  const lastRemoteKeyRef = useRef<string | null>(null)

  const isDisplay = userType === 'match'
  const isScoring = userType === 'scoring'
  const syncTopic = eventKey ? topicFor(eventKey.region, eventKey.event) : null
  const effectiveCycleMs = nexusCycleMs ?? manualCycleMin * 60000

  // Match Display sync health: green = update from the Scoring Table in the last 15 min,
  // yellow = connected but nothing recent ("Waiting for Scoring Table"), red = not connected.
  // In yellow/red the display follows the schedule's posted times instead.
  const SYNC_STALE_MS = 15 * 60 * 1000
  const syncFresh = lastRemoteAt !== null && now - lastRemoteAt < SYNC_STALE_MS
  const displaySyncState: 'good' | 'warn' | 'bad' = !syncConnected ? 'bad' : syncFresh ? 'good' : 'warn'

  // ======= Data Loading =======
  // Pull the team list + robot-game schedule from Nexus (only on the Start button press)
  const handleStartEvent = async (scoringConfirmed = false) => {
    const key = parseEventPath(eventPathInput)
    if (!key) {
      setLoadError('Enter an event path like /region/massachusetts/event/melrose')
      return
    }
    // Only one scoring table is expected: confirm before starting as one
    if (userType === 'scoring' && !scoringConfirmed) {
      setShowScoringWarning(true)
      return
    }
    storage.set('eventPath', eventPathInput)
    storage.set('userType', userType)
    setLoadError(null)
    setEventKey(key)

    if (userType === 'ranking') {
      setShowRankingPopup(true)
      return
    }

    setIsLoading(true)
    setNexusStatus({ state: 'loading' })
    try {
      const data = await NexusLoader.loadEvent(key)
      const times = computeSessionTimes(data.sessions, data.cycleMs ?? manualCycleMin * 60000)
      const loaded = sessionsToMatches(data.sessions, times)
      if (loaded.length === 0) {
        throw new Error('Nexus has no robot-game schedule for this event yet')
      }
      setTeamNames(data.teams)
      setNexusSessions(data.sessions)
      setNexusCycleMs(data.cycleMs)
      setMatches(loaded)
      setCurrentIndex(0)
      setLastRemoteAt(null)
      lastRemoteKeyRef.current = null
      setSessionStarted(true)
      setNexusStatus({ state: 'ok', at: Date.now() })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setLoadError(`Failed to load event from Nexus: ${message}`)
      setNexusStatus({ state: 'error', at: Date.now(), message })
      console.error('Error loading event from Nexus:', error)
    } finally {
      setIsLoading(false)
    }
  }

  // Pull rankings from the Nexus leaderboard (only on button presses)
  const handleLoadNexusRankings = async () => {
    if (!eventKey) return
    setNexusStatus({ state: 'loading' })
    try {
      const { rankings: loaded, unscored } = await NexusLoader.loadRankings(eventKey)
      if (loaded.length === 0) throw new Error('No teams found on the Nexus leaderboard')
      setRankings(loaded)
      setNexusStatus({
        state: 'ok',
        at: Date.now(),
        message: unscored ? `${unscored} team${unscored === 1 ? ' has' : 's have'} no scores yet` : undefined
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setLoadError(`Failed to load rankings from Nexus: ${message}`)
      setNexusStatus({ state: 'error', at: Date.now(), message })
    }
  }

  const handleBackToSetup = () => {
    setMatches([])
    setCurrentIndex(0)
    setIsEliminationMode(false)
    setEliminationPhase('setup')
    setHiddenTables(new Set())
    setSessionStarted(false)
  }

  const getTeamDisplay = (teamNumber: string): string => {
    // Check if this looks like a team number (all digits)
    const isNumeric = /^\d+$/.test(teamNumber)

    if (useTeamNames) {
      // If it's a numeric value, try to get the team name from the map
      if (isNumeric) {
        return TeamLoader.getTeamDisplay(teamNumber, teamNames)
      }
      // Otherwise it's already a team name, display as-is
      return teamNumber
    }

    // In number mode, only add # prefix if it's actually a number
    if (isNumeric) {
      return `#${teamNumber}`
    }
    // If it's a team name, display as-is
    return teamNumber
  }

  // Get sorted team numbers for dropdowns
  const getSortedTeamNumbers = (): string[] => {
    const teamNumbers = Array.from(teamNames.keys())

    if (useTeamNames) {
      // Sort alphabetically by team name
      return teamNumbers.sort((a, b) => {
        const nameA = teamNames.get(a) || a
        const nameB = teamNames.get(b) || b
        return nameA.localeCompare(nameB)
      })
    } else {
      // Sort numerically by team number
      return teamNumbers.sort((a, b) => parseInt(a) - parseInt(b))
    }
  }

  const handleSetEliminationMode = () => {
    // Preserve current matches and index before entering elimination mode
    setPreservedMatches(matches)
    setPreservedIndex(currentIndex)

    setIsEliminationMode(true)
    setEliminationPhase('setup')
    setMatches([]) // Clear the deck
    setCurrentIndex(0)

    // Pull the Nexus leaderboard unless rankings were already entered
    const hasRankings = rankings.some(r => (r.teamName && r.teamName.trim() !== '') || (r.teamNumber && r.teamNumber.trim() !== ''))
    if (eventKey && !hasRankings) {
      handleLoadNexusRankings()
    }
  }

  const handleStartEliminationMatches = () => {
    // Generate elimination matches from rankings
    const generatedMatches = EliminationMatchGenerator.generateMatches(rankings)
    setEliminationMatches(generatedMatches)
    setEliminationCurrentIndex(0)
    setEliminationPhase('matches')
  }

  const handleStartFinalsMatches = () => {
    setEliminationPhase('finals')
    setFinalsCurrentIndex(0)
  }

  const handleFinalsTeamChange = (matchIndex: number, position: 'r1' | 'r2' | 'g1' | 'g2' | 'b1' | 'b2', teamNumber: string) => {
    const newMatches = finalsMatches.map((match, idx) =>
      idx === matchIndex ? { ...match, [position]: teamNumber } : match
    )
    setFinalsMatches(newMatches)
  }

  const handleFinalsStartMatch = () => {
    if (finalsInActiveMode) {
      // Go back to setup mode (dropdowns)
      setFinalsInActiveMode(false)
    } else {
      // Start match - trigger animations and switch to active mode
      setFinalsInActiveMode(true)

      // Trigger pulse animation
      if (pulseEnabled) {
        setIsPulsing(true)
        setTimeout(() => setIsPulsing(false), pulseDuration * 1000)
      }
    }
  }

  // Scoring Table "Reset": back to the setup page with everything unloaded
  const handleResetEvent = () => {
    setShowResetConfirm(false)
    setMatches([])
    setCurrentIndex(0)
    setPreservedMatches([])
    setPreservedIndex(0)
    qualsRef.current = []
    setIsEliminationMode(false)
    setEliminationPhase('setup')
    setRankings(emptyRankings())
    setEliminationMatches([])
    setEliminationCurrentIndex(0)
    setFinalsMatches(EliminationMatchGenerator.createFinalsMatches())
    setFinalsCurrentIndex(0)
    setFinalsInActiveMode(false)
    setFinalsMatchNumber('')
    setHiddenTables(new Set())
    setTeamNames(new Map())
    setNexusSessions([])
    setNexusCycleMs(null)
    setNexusStatus({ state: 'idle' })
    setEventKey(null)
    setLoadError(null)
    setSessionStarted(false)
    setLastPublishAt(null)
    setPublishError(null)
  }

  // ======= Event timeline (Scoring Table sidebar) =======
  type Stage = 'setup' | 'quals' | 'rankings' | 'elims' | 'finals'
  const currentStage: Stage = !isEliminationMode
    ? 'quals'
    : eliminationPhase === 'setup' ? 'rankings' : eliminationPhase === 'matches' ? 'elims' : 'finals'
  const rankingsComplete = rankings.length > 0 &&
    rankings.every(r => (r.teamName && r.teamName.trim() !== '') || (r.teamNumber && r.teamNumber.trim() !== ''))
  const canGoToElims = eliminationMatches.length > 0 || rankingsComplete

  // Jump to any stage of the event. Elimination and finals data are kept when moving around.
  const goToStage = (stage: Stage) => {
    if (stage === currentStage) return
    if (stage === 'setup') {
      handleBackToSetup()
      return
    }
    if (stage === 'quals') {
      setMatches(preservedMatches.length ? preservedMatches : qualsRef.current)
      setCurrentIndex(preservedIndex)
      setIsEliminationMode(false)
      setEliminationPhase('setup')
      setFinalsInActiveMode(false)
      setHiddenTables(new Set())
      return
    }
    if (!isEliminationMode) {
      if (stage === 'rankings') {
        handleSetEliminationMode() // also pulls Nexus rankings if none are entered yet
        return
      }
      setPreservedMatches(matches)
      setPreservedIndex(currentIndex)
      setIsEliminationMode(true)
      setMatches([])
      setCurrentIndex(0)
    }
    setFinalsInActiveMode(false)
    if (stage === 'rankings') {
      setEliminationPhase('setup')
      setEliminationCurrentIndex(0)
    } else if (stage === 'elims') {
      if (currentStage === 'rankings' || eliminationMatches.length === 0) {
        handleStartEliminationMatches() // (re)build from the current rankings
      } else {
        setEliminationPhase('matches')
      }
      setFinalsCurrentIndex(0)
    } else {
      setEliminationPhase('finals')
      setFinalsCurrentIndex(0)
    }
  }

  const handleHideTable = (tableColor: string) => {
    setHiddenTables(prev => new Set(prev).add(tableColor))
  }

  const handleShowTable = (tableColor: string) => {
    setHiddenTables(prev => {
      const newSet = new Set(prev)
      newSet.delete(tableColor)
      return newSet
    })
  }

  const handleNextEliminationMatch = () => {
    if (eliminationPhase === 'matches') {
      // Move to next elimination match
      if (eliminationCurrentIndex + 1 < eliminationMatches.length) {
        setEliminationCurrentIndex(eliminationCurrentIndex + 1)
      } else {
        // All elimination matches complete, move to finals
        handleStartFinalsMatches()
      }
    } else if (eliminationPhase === 'finals') {
      // Move to next finals match
      if (finalsCurrentIndex + 1 < finalsMatches.length) {
        setFinalsCurrentIndex(finalsCurrentIndex + 1)
      }
    }

    // Trigger pulsing animation
    if (pulseEnabled) {
      setIsPulsing(true)
      setTimeout(() => {
        setIsPulsing(false)
      }, pulseDuration * 1000)
    }
  }

  // ======= Current Match Managing =======
  const cycleMatches = () => {
    if (currentIndex + 1 < matches.length) {
      setCurrentIndex(currentIndex + 1)
      if (pulseEnabled) {
        setIsPulsing(true)
        setTimeout(() => {
          setIsPulsing(false)
        }, pulseDuration * 1000)
      }
    } else {
      // All matches complete - trigger combined confetti animation
      createCombinedConfetti()
      lastTimeRef.current = 0
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current)
      }
      animationFrameRef.current = requestAnimationFrame(animate)
    }
  }

  const handleMatchIndexChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputValue = e.target.value
    setStartMatchInput(inputValue)

    if (inputValue === '') return // Allow empty value without updating

    const value = parseInt(inputValue)
    if (isEliminationMode && eliminationPhase === 'matches') {
      // Handle elimination matches
      if (!isNaN(value) && value >= 1 && value <= eliminationMatches.length) {
        setEliminationCurrentIndex(value - 1) // Convert to 0-based index
      }
    } else if (isEliminationMode && eliminationPhase === 'finals') {
      // Handle finals matches
      if (!isNaN(value) && value >= 1 && value <= finalsMatches.length) {
        setFinalsCurrentIndex(value - 1) // Convert to 0-based index
      }
    } else if (!isEliminationMode) {
      // Handle regular matches
      if (!isNaN(value) && value >= 1 && value <= matches.length) {
        setCurrentIndex(value - 1) // Convert to 0-based index
      }
    }
  }

  // Sync input values with currentIndex or eliminationCurrentIndex
  useEffect(() => {
    if (isEliminationMode && eliminationPhase === 'matches') {
      setStartMatchInput(String(eliminationCurrentIndex + 1))
    } else if (isEliminationMode && eliminationPhase === 'finals') {
      setStartMatchInput(String(finalsCurrentIndex + 1))
    } else if (!isEliminationMode) {
      setStartMatchInput(String(currentIndex + 1))
    }
  }, [currentIndex, eliminationCurrentIndex, finalsCurrentIndex, isEliminationMode, eliminationPhase])

  // ======= Scoring Table -> Match Display Sync =======
  // Remember the prelim schedule so a display can return to it when the scoring table leaves eliminations
  useEffect(() => {
    if (!isEliminationMode && matches.length > 0) qualsRef.current = matches
  }, [matches, isEliminationMode])

  const syncPhase: SyncState['phase'] = !isEliminationMode
    ? 'quals'
    : eliminationPhase === 'setup' ? 'elim-setup' : eliminationPhase === 'matches' ? 'elims' : 'finals'
  const inEvent = isEliminationMode || matches.length > 0

  // Scoring Table: what the displays need. Rankings aren't sent (displays show a waiting page during
  // the rankings step), and finals team picks are only sent once a finals match is started.
  const syncPayload: Omit<SyncState, 'v' | 'ts'> = {
    phase: syncPhase,
    qualIndex: isEliminationMode ? preservedIndex : currentIndex,
    elimIndex: eliminationCurrentIndex,
    finalsIndex: finalsCurrentIndex,
    finalsActive: finalsInActiveMode,
    finalsMatchNumber: finalsInActiveMode ? finalsMatchNumber : '',
    hiddenTables: Array.from(hiddenTables).sort(),
    elimMatches: syncPhase === 'elims' || syncPhase === 'finals' ? eliminationMatches.map(toCompact) : [],
    finalsMatches: syncPhase === 'finals' && finalsInActiveMode ? finalsMatches.map(toCompact) : []
  }
  // Publish only when this changes (not on every keystroke / dropdown pick that displays don't show)
  const syncPayloadKey = JSON.stringify(syncPayload)

  useEffect(() => {
    if (!isScoring || !syncTopic || !inEvent) return
    const send = () => {
      publishState(syncTopic, { v: 1, ts: Date.now(), ...JSON.parse(syncPayloadKey) })
        .then(() => { setPublishError(null); setLastPublishAt(Date.now()) })
        .catch((e) => setPublishError(e instanceof Error ? e.message : String(e)))
    }
    const timer = setTimeout(send, 1000)
    // Heartbeat: re-send the current state every 8 min so displays know the Scoring Table is still active.
    // Any real update restarts this timer, so heartbeats only go out during quiet stretches.
    const heartbeat = setInterval(send, 8 * 60 * 1000)
    return () => { clearTimeout(timer); clearInterval(heartbeat) }
  }, [isScoring, syncTopic, inEvent, syncPayloadKey])

  const triggerPulse = useCallback(() => {
    if (!pulseEnabled) return
    setIsPulsing(true)
    setTimeout(() => setIsPulsing(false), pulseDuration * 1000)
  }, [pulseEnabled, pulseDuration])

  // Match Display: mirror the scoring table's state
  const applyRemoteState = useCallback((s: SyncState) => {
    setLastRemoteAt(Date.now())
    const key = `${s.phase}:${s.qualIndex}:${s.elimIndex}:${s.finalsIndex}:${s.finalsActive}`
    if (lastRemoteKeyRef.current !== null && lastRemoteKeyRef.current !== key) triggerPulse()
    lastRemoteKeyRef.current = key

    const quals = qualsRef.current
    const qualIndex = Math.max(0, Math.min(s.qualIndex, quals.length - 1))
    if (s.phase === 'quals') {
      setIsEliminationMode(false)
      setEliminationPhase('setup')
      setMatches(quals)
      setCurrentIndex(qualIndex)
    } else {
      setPreservedMatches(quals)
      setPreservedIndex(qualIndex)
      setIsEliminationMode(true)
      setMatches([])
      setEliminationPhase(s.phase === 'elim-setup' ? 'setup' : s.phase === 'elims' ? 'matches' : 'finals')
      setEliminationMatches(s.elimMatches.map((c, i) => fromCompact(c, i + 1)))
      setEliminationCurrentIndex(s.elimIndex)
      if (s.finalsMatches.length) setFinalsMatches(s.finalsMatches.map(c => fromCompact(c, 0)))
      setFinalsCurrentIndex(s.finalsIndex)
      setFinalsInActiveMode(s.finalsActive)
      setFinalsMatchNumber(s.finalsMatchNumber)
    }
    setHiddenTables(new Set(s.hiddenTables))
  }, [triggerPulse])

  // Keep the subscription stable while still calling the latest applyRemoteState
  const applyRemoteRef = useRef(applyRemoteState)
  useEffect(() => { applyRemoteRef.current = applyRemoteState }, [applyRemoteState])

  useEffect(() => {
    if (!isDisplay || !syncTopic || !sessionStarted) return
    const sub = subscribeState(syncTopic, (s) => applyRemoteRef.current(s), setSyncConnected)
    return () => { sub.close(); setSyncConnected(false) }
  }, [isDisplay, syncTopic, sessionStarted])

  // Clock tick for the status readout and schedule-time fallback
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15000)
    return () => clearInterval(id)
  }, [])

  // Posted start time (minutes after midnight) for each prelim match
  const scheduleMinutes = useMemo<(number | undefined)[]>(() => {
    if (nexusSessions.length > 0) {
      return matchTimes(nexusSessions, computeSessionTimes(nexusSessions, effectiveCycleMs))
        .map(t => (t === undefined ? undefined : minutesOfDay(new Date(t))))
    }
    // Fallback: posted times on the match objects (only used in prelims, where matches is the prelim schedule)
    return matches.map(m => parseTimeOfDay(m.time))
  }, [nexusSessions, effectiveCycleMs, matches])

  // Match Display with no recent data from the scoring table: follow the posted schedule times (time of day only)
  useEffect(() => {
    if (!isDisplay || !sessionStarted || syncFresh || isEliminationMode || matches.length === 0) return
    if (scheduleMinutes.every(m => m === undefined)) return
    const nowMin = minutesOfDay(new Date(now))
    let best = 0
    scheduleMinutes.forEach((m, i) => { if (m !== undefined && m <= nowMin) best = i })
    best = Math.min(best, matches.length - 1)
    if (best !== currentIndex) {
      setCurrentIndex(best)
      triggerPulse()
    }
  }, [isDisplay, sessionStarted, syncFresh, isEliminationMode, matches.length, scheduleMinutes, now, currentIndex, triggerPulse])

  // ======= Names/Numbers "Both" cycle =======
  useEffect(() => {
    if (teamLabelMode !== 'both') return
    const schedule = (fn: () => void, ms: number) => {
      bothTimerRef.current?.clear()
      // Start paused if a table spin is running; it resumes when the spin ends
      bothTimerRef.current = new PausableTimeout(fn, ms, isSpinningRef.current)
    }
    // If a spin started in the same instant, wait for it to finish before flipping
    const whenNoSpin = (flip: () => void) => () => {
      const wait = spinBusyUntilRef.current - Date.now()
      if (wait > 0) schedule(whenNoSpin(flip), wait + 50)
      else flip()
    }
    const showNames = () => {
      setBothShowingNumbers(false)
      schedule(whenNoSpin(showNumbers), bothNamesSeconds * 1000)
    }
    const showNumbers = () => {
      setBothShowingNumbers(true)
      schedule(whenNoSpin(showNames), bothNumbersSeconds * 1000)
    }
    showNames()
    return () => {
      bothTimerRef.current?.clear()
      bothTimerRef.current = null
    }
  }, [teamLabelMode, bothNamesSeconds, bothNumbersSeconds])

  // Typing animation runs for labelSwitchSeconds whenever names <-> numbers flips
  useEffect(() => {
    const isFirstRun = prevUseTeamNamesRef.current === null
    if (prevUseTeamNamesRef.current === useTeamNames) return
    prevUseTeamNamesRef.current = useTeamNames
    if (isFirstRun) return
    const ms = labelSwitchSeconds * 1000
    if (ms <= 0) return
    typingEndsAtRef.current = Date.now() + ms
    isTypingRef.current = true
    setIsTyping(true)
    clearTimeout(typingTimerRef.current)
    typingTimerRef.current = setTimeout(() => {
      isTypingRef.current = false
      setIsTyping(false)
    }, ms)
  }, [useTeamNames, labelSwitchSeconds])

  // Table spin timer pauses while typing; the "Both" timer pauses while tables spin
  const isSpinning = spinningTableIndex !== -1
  useEffect(() => {
    if (isTyping) spinSchedulerRef.current?.pause()
    else spinSchedulerRef.current?.resume()
  }, [isTyping])
  useEffect(() => {
    isSpinningRef.current = isSpinning
    if (isSpinning) bothTimerRef.current?.pause()
    else bothTimerRef.current?.resume()
  }, [isSpinning])

  // ======= How-To (Esc) =======
  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (showScoringWarning) setShowScoringWarning(false)
      else if (showResetConfirm) setShowResetConfirm(false)
      else if (showRankingPopup) setShowRankingPopup(false)
      else setShowHowTo(prev => !prev)
    }
    window.addEventListener('keydown', handleEsc)
    return () => window.removeEventListener('keydown', handleEsc)
  }, [showRankingPopup, showScoringWarning, showResetConfirm])

  // ======= Confetti =======
  const createConfetti = useCallback(() => {
    const particles = ConfettiAnimation.createConfetti()
    setConfettiParticles(particles)
  }, [])

  const createCombinedConfetti = useCallback(() => {
    const particles = ConfettiAnimation.createCombinedConfetti()
    setConfettiParticles(particles)
  }, [])

  const animate = useCallback((currentTime: number) => {
    const deltaTime = lastTimeRef.current ? (currentTime - lastTimeRef.current) / 16.67 : 1 // Normalize to 60fps
    lastTimeRef.current = currentTime

    setConfettiParticles(prev => ConfettiAnimation.updateConfetti(prev, deltaTime))

    animationFrameRef.current = requestAnimationFrame(animate)
  }, [])
  
  useEffect(() => {
    const handleKeyPress = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        e.preventDefault()
        // Use combined confetti (both sprinkle and lego) in elimination/finals mode
        if (isEliminationMode) {
          createCombinedConfetti()
        } else {
          createConfetti()
        }
        lastTimeRef.current = 0
        if (animationFrameRef.current) {
          cancelAnimationFrame(animationFrameRef.current)
        }
        animationFrameRef.current = requestAnimationFrame(animate)
      }
    }

    window.addEventListener('keydown', handleKeyPress)
    return () => {
      window.removeEventListener('keydown', handleKeyPress)
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current)
      }
    }
  }, [animate, createConfetti, createCombinedConfetti, isEliminationMode])

  useEffect(() => {
    if (confettiParticles.length === 0 && animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current)
      animationFrameRef.current = undefined
    }
  }, [confettiParticles])

  // ======= Table Animations =======
  useEffect(() => {
    // Enable animations in both regular mode (when matches exist) and elimination mode
    const shouldAnimate = isEliminationMode
      ? eliminationPhase !== 'setup'
      : matches.length > 0

    if (!shouldAnimate || tableSpinInterval <= 0 || !tableSpinEnabled) return

    const spinAnimation = TableSpinAnimation.createSequentialSpin(
      setSpinningTableIndex,
      isPulsing,
      hiddenTables
    )

    let deferred: ReturnType<typeof setTimeout> | undefined
    const runSpin = () => {
      // If typing started in the same instant, spin right after it finishes
      const wait = typingEndsAtRef.current - Date.now()
      if (wait > 0) {
        deferred = setTimeout(runSpin, wait + 50)
        return
      }
      const visibleTables = 3 - hiddenTables.size
      if (!isPulsing && visibleTables > 0) {
        spinBusyUntilRef.current = Date.now() + (visibleTables - 1) * 800 + 1000 // matches TableSpinAnimation timing
      }
      spinAnimation()
    }

    const scheduler = new AnimationScheduler(runSpin, tableSpinInterval, tableSpinEnabled)
    if (isTypingRef.current) scheduler.pause() // start paused; resumes when typing ends
    scheduler.start()
    spinSchedulerRef.current = scheduler

    return () => {
      scheduler.stop()
      clearTimeout(deferred)
      if (spinSchedulerRef.current === scheduler) spinSchedulerRef.current = null
    }
  }, [matches.length, eliminationMatches.length, finalsMatches.length, tableSpinInterval, currentIndex, eliminationCurrentIndex, finalsCurrentIndex, isPulsing, tableSpinEnabled, isEliminationMode, eliminationPhase, hiddenTables])

  // ======= On-Deck Animations =======
  useEffect(() => {
    // Enable animations in both regular mode (when matches exist) and elimination mode
    const shouldAnimate = isEliminationMode
      ? eliminationPhase !== 'setup'
      : matches.length > 0

    if (!shouldAnimate || onDeckJiggleInterval <= 0 || !onDeckJiggleEnabled) return

    const totalMatches = isEliminationMode
      ? (eliminationPhase === 'matches' ? eliminationMatches.length : finalsMatches.length)
      : matches.length

    const currentIdx = isEliminationMode
      ? (eliminationPhase === 'matches' ? eliminationCurrentIndex : finalsCurrentIndex)
      : currentIndex

    const jiggleAnimation = OnDeckJiggleAnimation.createSequentialJiggle(
      totalMatches,
      currentIdx,
      setJigglingOnDeckIndex,
      isPulsing
    )

    const scheduler = new AnimationScheduler(jiggleAnimation, onDeckJiggleInterval, onDeckJiggleEnabled)
    scheduler.start()

    return () => scheduler.stop()
  }, [matches.length, eliminationMatches.length, finalsMatches.length, onDeckJiggleInterval, currentIndex, eliminationCurrentIndex, finalsCurrentIndex, onDeckJiggleEnabled, isPulsing, isEliminationMode, eliminationPhase])

  const currentMatch = matches[currentIndex]
  // Show all remaining matches as on-deck (will be limited by CSS overflow)
  const onDeckMatches = matches.slice(currentIndex + 1)

  // Determine which match to display in elimination mode
  const displayMatch = isEliminationMode
    ? (eliminationPhase === 'matches'
      ? eliminationMatches[eliminationCurrentIndex]
      : eliminationPhase === 'finals'
      ? finalsMatches[finalsCurrentIndex]
      : null)
    : currentMatch

  // Determine on-deck matches for elimination mode
  const eliminationOnDeckMatches = eliminationPhase === 'matches'
    ? eliminationMatches.slice(eliminationCurrentIndex + 1)
    : eliminationPhase === 'finals'
    ? finalsMatches.slice(finalsCurrentIndex + 1)
    : []

  if (matches.length === 0 && !isEliminationMode) {
    return (
      <div className="upload-container">
        <h1>Red Hawk Rumble FLL Qualifier</h1>
        <div className="upload-section">
          {isLoading ? (
            <div className="loading-message">Loading matches...</div>
          ) : (
            <>
              {loadError && <div className="error-message">{loadError}</div>}

              {now >= EVENT_NOTICE_FROM && now < EVENT_SETUP_START && (
                <div className="event-eve-notice">
                  <b>Heads up: the event is tomorrow.</b> The Scoring Table can only send a limited number of
                  match updates to the Match Display screens in a 24-hour period, and testing today may count
                  toward tomorrow's limit. Please keep test runs short, and avoid running a Scoring Table you don't need.
                </div>
              )}

              {/* Simplified initial view */}
              <div className="data-source-options">
                <div className="data-source-option">
                  <h3>Start Event</h3>
                  <div className="start-event-form">
                    <label
                      className="start-event-field has-tooltip"
                      data-tooltip="Open your event on fll.nexus and copy the part of the URL that looks like /region/massachusetts/event/melrose (a full fll.nexus link works too)."
                    >
                      <span>Nexus Event</span>
                      <input
                        type="text"
                        value={eventPathInput}
                        onChange={(e) => setEventPathInput(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') handleStartEvent() }}
                        placeholder="/region/massachusetts/event/melrose"
                        className="config-input"
                      />
                    </label>
                    <label
                      className="start-event-field has-tooltip"
                      data-tooltip="Choose what this instance of the display is for."
                    >
                      <span>User Type</span>
                      <select
                        value={userType}
                        onChange={(e) => { setUserType(e.target.value as UserType); storage.set('userType', e.target.value) }}
                        className="config-input"
                      >
                        <option value="match">Match Display</option>
                        <option value="ranking">Ranking Display</option>
                        <option value="scoring">Scoring Table*</option>
                      </select>
                    </label>
                    <div style={{display: 'flex', alignItems: 'center', gap: '1rem', justifyContent: 'center'}}>
                      <button
                        onClick={() => handleStartEvent()}
                        className="upload-label"
                        style={{border: 'none', cursor: 'pointer'}}
                      >
                        Start
                      </button>
                      <button
                        onClick={() => setShowHowTo(true)}
                        className="back-button secondary-button"
                      >
                        How To
                      </button>
                    </div>
                  </div>
                  <p className="instructions">
                    Loads the team list and robot-game schedule from fll.nexus.
                  </p>
                </div>

                {/* Advanced Options Toggle */}
                <div style={{textAlign: 'center', marginTop: '1rem'}}>
                  <button
                    onClick={() => setShowAdvancedOptions(!showAdvancedOptions)}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: '#4a9eff',
                      cursor: 'pointer',
                      fontSize: '1rem',
                      textDecoration: 'underline',
                      padding: '0.5rem'
                    }}
                  >
                    {showAdvancedOptions ? 'Hide Advanced Options' : 'Advanced Options'}
                  </button>
                </div>

                {/* Advanced Options - hidden by default */}
                {showAdvancedOptions && (
                  <>
                    <div className="animation-config">
                      <h3>Animation Settings</h3>

            <div className="config-group">
              <label htmlFor="table-spin">
                Table Animation Interval: {tableSpinInterval}s
              </label>
              <div className="slider-row">
                <div className="slider-container">
                  <span className="slider-label">Often</span>
                  <input
                    id="table-spin"
                    type="range"
                    min="10"
                    max="100"
                    step="5"
                    value={tableSpinInterval}
                    onChange={(e) => setTableSpinInterval(parseInt(e.target.value))}
                    className="config-slider"
                    disabled={!tableSpinEnabled}
                  />
                  <span className="slider-label">Infrequently</span>
                </div>
                <label className="checkbox-container">
                  <input
                    type="checkbox"
                    checked={tableSpinEnabled}
                    onChange={(e) => setTableSpinEnabled(e.target.checked)}
                    className="config-checkbox"
                  />
                  <span className="checkbox-label">Enable</span>
                </label>
              </div>
            </div>

            <div className="config-group">
              <label htmlFor="ondeck-jiggle">
                On-Deck Animation Interval: {onDeckJiggleInterval}s
              </label>
              <div className="slider-row">
                <div className="slider-container">
                  <span className="slider-label">Often</span>
                  <input
                    id="ondeck-jiggle"
                    type="range"
                    min="10"
                    max="100"
                    step="5"
                    value={onDeckJiggleInterval}
                    onChange={(e) => setOnDeckJiggleInterval(parseInt(e.target.value))}
                    className="config-slider"
                    disabled={!onDeckJiggleEnabled}
                  />
                  <span className="slider-label">Infrequently</span>
                </div>
                <label className="checkbox-container">
                  <input
                    type="checkbox"
                    checked={onDeckJiggleEnabled}
                    onChange={(e) => setOnDeckJiggleEnabled(e.target.checked)}
                    className="config-checkbox"
                  />
                  <span className="checkbox-label">Enable</span>
                </label>
              </div>
            </div>

            <div className="config-group">
              <div className="slider-row" style={{justifyContent: 'center', gap: '1rem'}}>
                <label htmlFor="pulse-duration">Match Start Animation Duration (seconds):</label>
                <input
                  id="pulse-duration"
                  type="number"
                  min="0"
                  value={pulseDuration}
                  onChange={(e) => setPulseDuration(parseInt(e.target.value) || 0)}
                  className="config-input"
                  disabled={!pulseEnabled}
                  style={{margin: 0}}
                />
                <label className="checkbox-container">
                  <input
                    type="checkbox"
                    checked={pulseEnabled}
                    onChange={(e) => setPulseEnabled(e.target.checked)}
                    className="config-checkbox"
                  />
                  <span className="checkbox-label">Enable</span>
                </label>
              </div>
            </div>

            <div className="config-row-3">
              <div className="config-group">
                <label htmlFor="both-names">Duration for Team Name: {bothNamesSeconds}s</label>
                <div className="slider-container">
                  <span className="slider-label">5s</span>
                  <input
                    id="both-names"
                    type="range"
                    min="5"
                    max="120"
                    step="5"
                    value={bothNamesSeconds}
                    onChange={(e) => setBothNamesSeconds(parseInt(e.target.value))}
                    className="config-slider"
                  />
                  <span className="slider-label">120s</span>
                </div>
              </div>

              <div className="config-group">
                <label htmlFor="both-numbers">Duration for Team Number: {bothNumbersSeconds}s</label>
                <div className="slider-container">
                  <span className="slider-label">1s</span>
                  <input
                    id="both-numbers"
                    type="range"
                    min="1"
                    max="30"
                    step="1"
                    value={bothNumbersSeconds}
                    onChange={(e) => setBothNumbersSeconds(parseInt(e.target.value))}
                    className="config-slider"
                  />
                  <span className="slider-label">30s</span>
                </div>
              </div>

              <div className="config-group">
                <label htmlFor="label-switch">
                  Team Name/number Animation Duration: {labelSwitchSeconds === 0 ? 'off' : `${labelSwitchSeconds}s`}
                </label>
                <div className="slider-container">
                  <span className="slider-label">Off</span>
                  <input
                    id="label-switch"
                    type="range"
                    min="0"
                    max="5"
                    step="0.5"
                    value={labelSwitchSeconds}
                    onChange={(e) => setLabelSwitchSeconds(parseFloat(e.target.value))}
                    className="config-slider"
                  />
                  <span className="slider-label">5s</span>
                </div>
              </div>
            </div>
                    </div>
                  </>
                )}
              </div>
            </>
          )}
        </div>
        <p className="instructions">
          Press Esc at any time to open the How To guide.
        </p>
        <div style={{
          marginTop: '2rem',
          paddingTop: '1rem',
          borderTop: '1px solid rgba(255, 255, 255, 0.1)',
          textAlign: 'center',
          opacity: 0.6
        }}>
          <a
            href="https://github.com/FRC2713/rumble-display"
            target="_blank"
            rel="noopener noreferrer"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.5rem',
              color: '#999',
              textDecoration: 'none',
              fontSize: '0.85rem',
              transition: 'opacity 0.2s'
            }}
            onMouseEnter={(e) => e.currentTarget.style.opacity = '1'}
            onMouseLeave={(e) => e.currentTarget.style.opacity = '0.6'}
          >
            <svg height="20" width="20" viewBox="0 0 16 16" fill="currentColor">
              <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/>
            </svg>
            View on GitHub
          </a>
        </div>
        {showRankingPopup && eventKey && (
          <div className="modal-backdrop" onClick={() => setShowRankingPopup(false)}>
            <div className="modal-dialog modal-centered" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
              <button className="modal-close" onClick={() => setShowRankingPopup(false)} title="Close (Esc)">×</button>
              <h2>Ranking Display</h2>
              <p>Rankings are shown live on the Nexus leaderboard:</p>
              <p>
                <a href={nexusPageUrl(eventKey, 'leaderboard')} target="_blank" rel="noopener noreferrer" className="upload-label" style={{display: 'inline-block', textDecoration: 'none'}}>
                  Open Rankings on Nexus
                </a>
              </p>
              <p>Once it's open, click the full-screen icon on the leaderboard page to go into full screen mode.</p>
            </div>
          </div>
        )}
        {showScoringWarning && (
          <div className="modal-backdrop" onClick={() => setShowScoringWarning(false)}>
            <div className="modal-dialog" onClick={(e) => e.stopPropagation()} role="alertdialog" aria-modal="true">
              <h2>⚠️ Scoring Table</h2>
              <p>
                Only <b>one</b> Scoring Table should be running at a time. The Scoring Table controls the match
                number and event stage for every screen at the event.
              </p>
              <br />
              <p>
                <i><b>Multiple Scoring Tables running at the same time will cause unexpected behavior.</b></i>
              </p>
              <br />
              <p>
                To follow along with the match progression, choose <b>Match Display</b> instead.
              </p>
              <div className="modal-actions">
                <button className="back-button secondary-button" onClick={() => setShowScoringWarning(false)}>
                  Go Back
                </button>
                <button
                  className="elimination-button secondary-button"
                  onClick={() => {
                    setShowScoringWarning(false)
                    handleStartEvent(true)
                  }}
                >
                  Continue
                </button>
              </div>
            </div>
          </div>
        )}
        {showHowTo && <HowToDialog onClose={() => setShowHowTo(false)} />}
      </div>
    )
  }

  const timeline: { stage: Stage; label: string; detail: string; disabled?: boolean }[] = [
    { stage: 'setup', label: 'Setup', detail: 'Event & user type' },
    {
      stage: 'quals',
      label: 'Qualifying Matches',
      detail: (() => {
        const total = isEliminationMode ? preservedMatches.length : matches.length
        const idx = isEliminationMode ? preservedIndex : currentIndex
        return total ? `Match ${idx + 1} of ${total}` : ''
      })()
    },
    { stage: 'rankings', label: 'Rankings', detail: rankingsComplete ? `${rankings.length} teams ranked` : 'Not loaded yet' },
    {
      stage: 'elims',
      label: 'Elimination Matches',
      detail: eliminationMatches.length
        ? `Match ${eliminationCurrentIndex + 1} of ${eliminationMatches.length}`
        : canGoToElims ? 'Ready' : 'Needs rankings',
      disabled: !canGoToElims
    },
    { stage: 'finals', label: 'Finals', detail: currentStage === 'finals' && finalsInActiveMode ? 'In progress' : 'Set up manually' }
  ]
  const currentStageIdx = timeline.findIndex(t => t.stage === currentStage)

  return (
    <div className={`display-container ${isScoring ? `has-sidebar ${sidebarCollapsed ? 'sidebar-collapsed' : ''}` : ''}`}>
      {isScoring && (
        <nav className="event-sidebar" aria-label="Event timeline">
          <button
            className="sidebar-toggle"
            onClick={() => {
              setSidebarCollapsed(c => { storage.set('sidebarCollapsed', c ? '0' : '1'); return !c })
            }}
            title={sidebarCollapsed ? 'Expand timeline' : 'Collapse timeline'}
          >
            {sidebarCollapsed ? '»' : '«'}
          </button>
          {!sidebarCollapsed && <div className="sidebar-title">Event Timeline</div>}
          <ol className="timeline">
            {timeline.map((t, i) => (
              <li
                key={t.stage}
                className={`timeline-item ${i < currentStageIdx ? 'done' : ''} ${i === currentStageIdx ? 'current' : ''} ${t.disabled ? 'disabled' : ''}`}
              >
                <button
                  onClick={() => goToStage(t.stage)}
                  disabled={t.disabled || i === currentStageIdx}
                  title={t.disabled ? `${t.label}: load rankings first` : `${t.label}${t.detail ? ` · ${t.detail}` : ''}`}
                >
                  <span className="timeline-dot" />
                  {!sidebarCollapsed && (
                    <span className="timeline-text">
                      <span className="timeline-label">{t.label}</span>
                      {t.detail && <span className="timeline-detail">{t.detail}</span>}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ol>
          <button
            className="sidebar-reset"
            onClick={() => setShowResetConfirm(true)}
            title="Reset: unload the event and return to setup"
          >
            {sidebarCollapsed ? '⟲' : '⟲ Reset'}
          </button>
        </nav>
      )}
      {confettiParticles.length > 0 && (
        <div className="confetti-container">
          {confettiParticles.map((particle) => (
            <div
              key={particle.id}
              className={`confetti ${particle.shape === 'lego' ? 'confetti-lego' : ''}`}
              style={{
                transform: `translate(${particle.x}px, ${particle.y}px) rotate(${particle.rotation}deg)`,
                backgroundColor: particle.color
              }}
            />
          ))}
        </div>
      )}
      <div className="controls">
        {isDisplay ? (
          // Match Display follows the Scoring Table; it never sets the match or event stage
          <button onClick={handleBackToSetup} className="back-button secondary-button">
            Back to Setup
          </button>
        ) : !isEliminationMode ? (
          currentIndex === matches.length - 1 && matches.length > 0 ? (
            <button onClick={handleSetEliminationMode} className="elimination-button secondary-button">
              Go To Eliminations
            </button>
          ) : (
            <button onClick={cycleMatches} className="cycle-button">
              Next Match
            </button>
          )
        ) : eliminationPhase === 'setup' ? (
          <>
            <button
              onClick={handleStartEliminationMatches}
              className="cycle-button"
              disabled={!rankings.every(r => (r.teamName && r.teamName.trim() !== '') || (r.teamNumber && r.teamNumber.trim() !== ''))}
              style={{
                opacity: !rankings.every(r => (r.teamName && r.teamName.trim() !== '') || (r.teamNumber && r.teamNumber.trim() !== '')) ? 0.5 : 1,
                cursor: !rankings.every(r => (r.teamName && r.teamName.trim() !== '') || (r.teamNumber && r.teamNumber.trim() !== '')) ? 'not-allowed' : 'pointer'
              }}
            >
              Start Elimination Matches
            </button>
            {!rankings.every(r => (r.teamName && r.teamName.trim() !== '') || (r.teamNumber && r.teamNumber.trim() !== '')) && (
              <div style={{
                fontSize: '0.85rem',
                color: '#ff9999',
                marginTop: '0.5rem',
                textAlign: 'center'
              }}>
                Please fill in all {rankings.length} teams in the rankings table ({rankings.filter(r => (r.teamName && r.teamName.trim() !== '') || (r.teamNumber && r.teamNumber.trim() !== '')).length}/{rankings.length} completed)
              </div>
            )}
          </>
        ) : eliminationPhase === 'finals' ? (
          <>
            <button onClick={handleFinalsStartMatch} className="cycle-button">
              {finalsInActiveMode ? 'Next Match' : 'Start Match'}
            </button>
          </>
        ) : (
          <>
            {eliminationCurrentIndex === eliminationMatches.length - 1 ? (
              <button onClick={handleNextEliminationMatch} className="elimination-button secondary-button">
                Go To Finals
              </button>
            ) : (
              <button onClick={handleNextEliminationMatch} className="cycle-button">
                Next Match
              </button>
            )}
          </>
        )}
        <div className={`matches-starting ${isPulsing ? 'show' : 'hide'}`}>
          New Matches: Begin Setup
        </div>
        <div className="control-group rocker-switch-group">
          {/* Click cycles Both -> Names -> Numbers */}
          <button
            type="button"
            className={`rocker-switch rocker-mode-${teamLabelMode}`}
            onClick={(e) => {
              setTeamLabelMode(m => (m === 'both' ? 'names' : m === 'names' ? 'numbers' : 'both'))
              e.currentTarget.blur() // so Space (confetti) doesn't also flip the toggle
            }}
            title={teamLabelMode === 'both'
              ? `Both: names, switching to numbers for ${bothNumbersSeconds}s every ${bothNamesSeconds}s`
              : teamLabelMode === 'names' ? 'Names' : 'Numbers'}
          >
            <span className="rocker-slider">
              <span className="rocker-label rocker-label-left">Numbers</span>
              <span className="rocker-divider">|</span>
              <span className="rocker-label rocker-label-right">Names</span>
            </span>
          </button>
        </div>
        {/* Hide Current Match input in Finals mode */}
        {!(isEliminationMode && eliminationPhase === 'finals') && !(isDisplay && isEliminationMode && eliminationPhase === 'setup') && (
          <div className="control-group match-range-group">
            <label htmlFor="current-match">Current Match:</label>
            <input
              id="current-match"
              type="number"
              min="1"
              max={isEliminationMode && eliminationPhase === 'matches' ? eliminationMatches.length : matches.length}
              value={startMatchInput}
              onChange={handleMatchIndexChange}
              disabled={isDisplay}
            />
            <span className="status-text">of {isEliminationMode && eliminationPhase === 'matches' ? eliminationMatches.length : matches.length}</span>
          </div>
        )}
      </div>

      <div className="display-area">
        {isEliminationMode && eliminationPhase === 'finals' && isDisplay && !finalsInActiveMode ? (
          <div className="playoffs-pending">
            <h2>Finals</h2>
            <p>The next finals match is being set up</p>
          </div>
        ) : isEliminationMode && eliminationPhase === 'setup' && isDisplay ? (
          <div className="playoffs-pending">
            <h2>Qualifying Matches have completed!</h2>
            <p>The Playoffs will begin shortly</p>
          </div>
        ) : isEliminationMode && eliminationPhase === 'setup' ? (
          <>
            {/* Show rankings first during setup */}
            <div className="on-deck on-deck-setup">
              <div className="on-deck-header">
                <h2>Team Rankings</h2>
                {!isDisplay && eventKey && (
                  <button
                    onClick={handleLoadNexusRankings}
                    className="elimination-button secondary-button"
                    disabled={nexusStatus.state === 'loading'}
                  >
                    {nexusStatus.state === 'loading' ? 'Loading…' : 'Reload Rankings from Nexus'}
                  </button>
                )}
              </div>
              <div className="on-deck-list">
                <RankingsTable
                  rankings={rankings}
                  onChange={setRankings}
                />
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="active-tables">
              <h2>
                {isEliminationMode
                  ? (eliminationPhase === 'finals' ? 'Finals Match' : 'Elimination Match')
                  : 'Current Match'}
              </h2>
              {isEliminationMode && eliminationPhase === 'finals' && !finalsInActiveMode && !isDisplay && (
                <p style={{ fontSize: '0.9rem', marginBottom: '1rem', color: '#999' }}>
                  Configure the finals matches manually. Use the dropdowns and inputs to fill in each table's information. Then press 'Start Match'.
                </p>
              )}
              {isEliminationMode && eliminationPhase === 'finals' && finalsInActiveMode && !isDisplay && (
                <p style={{ fontSize: '0.9rem', marginBottom: '1rem', color: '#999' }}>
                  Press 'Next Match' to configure another finals match.
                </p>
              )}
              {displayMatch && (
            <div className={`tables-grid ${isEliminationMode ? 'elimination-mode' : ''} ${isEliminationMode && eliminationPhase === 'finals' ? 'finals-mode' : ''}`}>
              {/* Red Table */}
              {!hiddenTables.has('red') && (
              <div
                className={`table-card vertical ${isPulsing ? 'pulse' : ''} ${spinningTableIndex === 0 ? 'spin' : ''}`}
              >
                <button className="hide-table-button" onClick={() => handleHideTable('red')} title="Hide Red Table">
                  ×
                </button>
                <div className="table-number table-red">R</div>
                <div className="match-number">
                  {isEliminationMode && eliminationPhase === 'finals' ? (
                    (finalsInActiveMode || isDisplay) ? (
                      finalsMatchNumber ? `Finals Match #${finalsMatchNumber}` : 'Finals Match'
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', justifyContent: 'center' }}>
                        <span>Finals Match #</span>
                        <input
                          type="number"
                          value={finalsMatchNumber}
                          onChange={(e) => setFinalsMatchNumber(e.target.value)}
                          placeholder=""
                          style={{
                            width: '3rem',
                            padding: '0.2rem 0.4rem',
                            fontSize: '0.9rem',
                            border: '1px solid #666',
                            borderRadius: '4px',
                            backgroundColor: '#2a2a2a',
                            color: '#fff',
                            textAlign: 'center'
                          }}
                        />
                      </div>
                    )
                  ) : isEliminationMode
                    ? `Elimination Match ${eliminationCurrentIndex + 1}`
                    : `Match #${displayMatch.number}`}
                </div>
                <div className="team team-red team-1">
                  {isEliminationMode && eliminationPhase === 'finals' && !finalsInActiveMode && !isDisplay ? (
                    <div className="team-dropdown-container-inline">
                      <span className="team-label-inline">R1:</span>
                      <select
                        className="team-dropdown-inline"
                        value={displayMatch.r1}
                        onChange={(e) => handleFinalsTeamChange(finalsCurrentIndex, 'r1', e.target.value)}
                      >
                        <option value="">Select Team</option>
                        {getSortedTeamNumbers().map(num => (
                          <option key={num} value={num}>
                            {getTeamDisplay(num)}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div className="team-name" data-label={isEliminationMode && eliminationPhase === 'matches' && displayMatch.r1Rank ? `#${displayMatch.r1Rank}` : "R1"}><TypedText text={getTeamDisplay(displayMatch.r1)} modeKey={useTeamNames} durationMs={labelSwitchSeconds * 1000} /></div>
                  )}
                </div>
                <div className="team team-red team-2">
                  {isEliminationMode && eliminationPhase === 'finals' && !finalsInActiveMode && !isDisplay ? (
                    <div className="team-dropdown-container-inline">
                      <span className="team-label-inline">R2:</span>
                      <select
                        className="team-dropdown-inline"
                        value={displayMatch.r2}
                        onChange={(e) => handleFinalsTeamChange(finalsCurrentIndex, 'r2', e.target.value)}
                      >
                        <option value="">Select Team</option>
                        {getSortedTeamNumbers().map(num => (
                          <option key={num} value={num}>
                            {getTeamDisplay(num)}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div className="team-name" data-label={isEliminationMode && eliminationPhase === 'matches' && displayMatch.r2Rank ? `#${displayMatch.r2Rank}` : "R2"}><TypedText text={getTeamDisplay(displayMatch.r2)} modeKey={useTeamNames} durationMs={labelSwitchSeconds * 1000} /></div>
                  )}
                </div>
              </div>
              )}

              {/* Green Table */}
              {!hiddenTables.has('green') && (
              <div
                className={`table-card vertical ${isPulsing ? 'pulse' : ''} ${spinningTableIndex === 1 ? 'spin' : ''}`}
              >
                <button className="hide-table-button" onClick={() => handleHideTable('green')} title="Hide Green Table">
                  ×
                </button>
                <div className="table-number table-green">G</div>
                <div className="match-number">
                  {isEliminationMode && eliminationPhase === 'finals' ? (
                    (finalsInActiveMode || isDisplay) ? (
                      finalsMatchNumber ? `Finals Match #${finalsMatchNumber}` : 'Finals Match'
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', justifyContent: 'center' }}>
                        <span>Finals Match #</span>
                        <input
                          type="number"
                          value={finalsMatchNumber}
                          onChange={(e) => setFinalsMatchNumber(e.target.value)}
                          placeholder=""
                          style={{
                            width: '3rem',
                            padding: '0.2rem 0.4rem',
                            fontSize: '0.9rem',
                            border: '1px solid #666',
                            borderRadius: '4px',
                            backgroundColor: '#2a2a2a',
                            color: '#fff',
                            textAlign: 'center'
                          }}
                        />
                      </div>
                    )
                  ) : isEliminationMode
                    ? `Elimination Match ${eliminationCurrentIndex + 1}`
                    : `Match #${displayMatch.number}`}
                </div>
                <div className="team team-green team-1">
                  {isEliminationMode && eliminationPhase === 'finals' && !finalsInActiveMode && !isDisplay ? (
                    <div className="team-dropdown-container-inline">
                      <span className="team-label-inline">G1:</span>
                      <select
                        className="team-dropdown-inline"
                        value={displayMatch.g1}
                        onChange={(e) => handleFinalsTeamChange(finalsCurrentIndex, 'g1', e.target.value)}
                      >
                        <option value="">Select Team</option>
                        {getSortedTeamNumbers().map(num => (
                          <option key={num} value={num}>
                            {getTeamDisplay(num)}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div className="team-name" data-label={isEliminationMode && eliminationPhase === 'matches' && displayMatch.g1Rank ? `#${displayMatch.g1Rank}` : "G1"}><TypedText text={getTeamDisplay(displayMatch.g1)} modeKey={useTeamNames} durationMs={labelSwitchSeconds * 1000} /></div>
                  )}
                </div>
                <div className="team team-green team-2">
                  {isEliminationMode && eliminationPhase === 'finals' && !finalsInActiveMode && !isDisplay ? (
                    <div className="team-dropdown-container-inline">
                      <span className="team-label-inline">G2:</span>
                      <select
                        className="team-dropdown-inline"
                        value={displayMatch.g2}
                        onChange={(e) => handleFinalsTeamChange(finalsCurrentIndex, 'g2', e.target.value)}
                      >
                        <option value="">Select Team</option>
                        {getSortedTeamNumbers().map(num => (
                          <option key={num} value={num}>
                            {getTeamDisplay(num)}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div className="team-name" data-label={isEliminationMode && eliminationPhase === 'matches' && displayMatch.g2Rank ? `#${displayMatch.g2Rank}` : "G2"}><TypedText text={getTeamDisplay(displayMatch.g2)} modeKey={useTeamNames} durationMs={labelSwitchSeconds * 1000} /></div>
                  )}
                </div>
              </div>
              )}

              {/* Blue Table */}
              {!hiddenTables.has('blue') && (
              <div
                className={`table-card vertical ${isPulsing ? 'pulse' : ''} ${spinningTableIndex === 2 ? 'spin' : ''}`}
              >
                <button className="hide-table-button" onClick={() => handleHideTable('blue')} title="Hide Blue Table">
                  ×
                </button>
                <div className="table-number table-blue">B</div>
                <div className="match-number">
                  {isEliminationMode && eliminationPhase === 'finals' ? (
                    (finalsInActiveMode || isDisplay) ? (
                      finalsMatchNumber ? `Finals Match #${finalsMatchNumber}` : 'Finals Match'
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', justifyContent: 'center' }}>
                        <span>Finals Match #</span>
                        <input
                          type="number"
                          value={finalsMatchNumber}
                          onChange={(e) => setFinalsMatchNumber(e.target.value)}
                          placeholder=""
                          style={{
                            width: '3rem',
                            padding: '0.2rem 0.4rem',
                            fontSize: '0.9rem',
                            border: '1px solid #666',
                            borderRadius: '4px',
                            backgroundColor: '#2a2a2a',
                            color: '#fff',
                            textAlign: 'center'
                          }}
                        />
                      </div>
                    )
                  ) : isEliminationMode
                    ? `Elimination Match ${eliminationCurrentIndex + 1}`
                    : `Match #${displayMatch.number}`}
                </div>
                <div className="team team-blue team-1">
                  {isEliminationMode && eliminationPhase === 'finals' && !finalsInActiveMode && !isDisplay ? (
                    <div className="team-dropdown-container-inline">
                      <span className="team-label-inline">B1:</span>
                      <select
                        className="team-dropdown-inline"
                        value={displayMatch.b1}
                        onChange={(e) => handleFinalsTeamChange(finalsCurrentIndex, 'b1', e.target.value)}
                      >
                        <option value="">Select Team</option>
                        {getSortedTeamNumbers().map(num => (
                          <option key={num} value={num}>
                            {getTeamDisplay(num)}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div className="team-name" data-label={isEliminationMode && eliminationPhase === 'matches' && displayMatch.b1Rank ? `#${displayMatch.b1Rank}` : "B1"}><TypedText text={getTeamDisplay(displayMatch.b1)} modeKey={useTeamNames} durationMs={labelSwitchSeconds * 1000} /></div>
                  )}
                </div>
                <div className="team team-blue team-2">
                  {isEliminationMode && eliminationPhase === 'finals' && !finalsInActiveMode && !isDisplay ? (
                    <div className="team-dropdown-container-inline">
                      <span className="team-label-inline">B2:</span>
                      <select
                        className="team-dropdown-inline"
                        value={displayMatch.b2}
                        onChange={(e) => handleFinalsTeamChange(finalsCurrentIndex, 'b2', e.target.value)}
                      >
                        <option value="">Select Team</option>
                        {getSortedTeamNumbers().map(num => (
                          <option key={num} value={num}>
                            {getTeamDisplay(num)}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div className="team-name" data-label={isEliminationMode && eliminationPhase === 'matches' && displayMatch.b2Rank ? `#${displayMatch.b2Rank}` : "B2"}><TypedText text={getTeamDisplay(displayMatch.b2)} modeKey={useTeamNames} durationMs={labelSwitchSeconds * 1000} /></div>
                  )}
                </div>
              </div>
              )}
            </div>
          )}

          {/* Show hidden tables buttons */}
          {hiddenTables.size > 0 && (
            <div className="show-tables-panel">
              <h3>Inactive Tables:</h3>
              {hiddenTables.has('red') && (
                <button className="show-table-button table-red" onClick={() => handleShowTable('red')}>
                  Red
                </button>
              )}
              {hiddenTables.has('green') && (
                <button className="show-table-button table-green" onClick={() => handleShowTable('green')}>
                  Green
                </button>
              )}
              {hiddenTables.has('blue') && (
                <button className="show-table-button table-blue" onClick={() => handleShowTable('blue')}>
                  Blue
                </button>
              )}
            </div>
          )}
            </div>

            {/* Only show on-deck section when not in finals */}
            {!(isEliminationMode && eliminationPhase === 'finals') && (
            <div className="on-deck">
              <div className="on-deck-header">
                <h2>On Deck</h2>
              </div>
              <div className="on-deck-list">
                {isEliminationMode ? (
                  eliminationOnDeckMatches.map((match, index) => (
                  <div key={index} className={`on-deck-card-compact ${jigglingOnDeckIndex === index ? 'jiggle' : ''}`}>
                    <div className="match-number-ondeck">
                      {eliminationPhase === 'matches' ? `Elim Match ${eliminationCurrentIndex + index + 2}` : 'Finals Match'}:
                    </div>
                    <div className="team-inline team-inline-red team-inline-1">
                      <span className="team-label-small">R1:</span>
                      <span className="team-name-small"><TypedText text={getTeamDisplay(match.r1)} modeKey={useTeamNames} durationMs={labelSwitchSeconds * 1000} /></span>
                    </div>
                    <div className="team-inline team-inline-red team-inline-2">
                      <span className="team-label-small">R2:</span>
                      <span className="team-name-small"><TypedText text={getTeamDisplay(match.r2)} modeKey={useTeamNames} durationMs={labelSwitchSeconds * 1000} /></span>
                    </div>
                    <div className="team-inline team-inline-green team-inline-1">
                      <span className="team-label-small">G1:</span>
                      <span className="team-name-small"><TypedText text={getTeamDisplay(match.g1)} modeKey={useTeamNames} durationMs={labelSwitchSeconds * 1000} /></span>
                    </div>
                    <div className="team-inline team-inline-green team-inline-2">
                      <span className="team-label-small">G2:</span>
                      <span className="team-name-small"><TypedText text={getTeamDisplay(match.g2)} modeKey={useTeamNames} durationMs={labelSwitchSeconds * 1000} /></span>
                    </div>
                    <div className="team-inline team-inline-blue team-inline-1">
                      <span className="team-label-small">B1:</span>
                      <span className="team-name-small"><TypedText text={getTeamDisplay(match.b1)} modeKey={useTeamNames} durationMs={labelSwitchSeconds * 1000} /></span>
                    </div>
                    <div className="team-inline team-inline-blue team-inline-2">
                      <span className="team-label-small">B2:</span>
                      <span className="team-name-small"><TypedText text={getTeamDisplay(match.b2)} modeKey={useTeamNames} durationMs={labelSwitchSeconds * 1000} /></span>
                    </div>
                  </div>
                ))
                ) : (
                  onDeckMatches.map((match, index) => (
                  <div key={match.number} className={`on-deck-card-compact ${jigglingOnDeckIndex === index ? 'jiggle' : ''}`}>
                    <div className="match-number-ondeck">Match #{match.number}:</div>
                    <div className="team-inline team-inline-red team-inline-1">
                      <span className="team-label-small">R1:</span>
                      <span className="team-name-small"><TypedText text={getTeamDisplay(match.r1)} modeKey={useTeamNames} durationMs={labelSwitchSeconds * 1000} /></span>
                    </div>
                    <div className="team-inline team-inline-red team-inline-2">
                      <span className="team-label-small">R2:</span>
                      <span className="team-name-small"><TypedText text={getTeamDisplay(match.r2)} modeKey={useTeamNames} durationMs={labelSwitchSeconds * 1000} /></span>
                    </div>
                    <div className="team-inline team-inline-green team-inline-1">
                      <span className="team-label-small">G1:</span>
                      <span className="team-name-small"><TypedText text={getTeamDisplay(match.g1)} modeKey={useTeamNames} durationMs={labelSwitchSeconds * 1000} /></span>
                    </div>
                    <div className="team-inline team-inline-green team-inline-2">
                      <span className="team-label-small">G2:</span>
                      <span className="team-name-small"><TypedText text={getTeamDisplay(match.g2)} modeKey={useTeamNames} durationMs={labelSwitchSeconds * 1000} /></span>
                    </div>
                    <div className="team-inline team-inline-blue team-inline-1">
                      <span className="team-label-small">B1:</span>
                      <span className="team-name-small"><TypedText text={getTeamDisplay(match.b1)} modeKey={useTeamNames} durationMs={labelSwitchSeconds * 1000} /></span>
                    </div>
                    <div className="team-inline team-inline-blue team-inline-2">
                      <span className="team-label-small">B2:</span>
                      <span className="team-name-small"><TypedText text={getTeamDisplay(match.b2)} modeKey={useTeamNames} durationMs={labelSwitchSeconds * 1000} /></span>
                    </div>
                  </div>
                )))}
              </div>
            </div>
            )}
          </>
        )}
      </div>

      {/* Status bar: sync source + Nexus data (reserved strip at the bottom, never overlaps content) */}
      <div className="status-bar">
        <div className="status-item">
          <span className={`status-dot ${
            isScoring ? (!syncTopic || publishError ? 'bad' : 'good') : displaySyncState
          }`} />
          {isScoring
            ? (!syncTopic
              ? 'Scoring Table · not broadcasting (no event path)'
              : publishError
              ? `Scoring Table · broadcast failed (${publishError})`
              : `Scoring Table · broadcasting${lastPublishAt ? ` · ${formatAgo(now - lastPublishAt)}` : ''}`)
            : `${displaySyncState === 'good'
                ? 'Synced to Scoring Table'
                : displaySyncState === 'warn' ? 'Waiting for Scoring Table' : 'Not connected to Scoring Table'
              }${lastRemoteAt !== null ? ` · last update ${formatAgo(now - lastRemoteAt)}` : ''}${
                displaySyncState === 'good' ? ''
                  : scheduleMinutes.some(m => m !== undefined) ? ' · using schedule times' : ' · no schedule times'
              }`}
        </div>
        <div className="status-item">
          <span className={`status-dot ${nexusStatus.state === 'ok' ? 'good' : nexusStatus.state === 'error' ? 'bad' : ''}`} />
          {nexusStatus.state === 'loading'
            ? 'Nexus · loading…'
            : nexusStatus.state === 'error'
            ? `Nexus · error: ${nexusStatus.message}`
            : nexusStatus.state === 'ok' && nexusStatus.at
            ? `Nexus · pulled ${new Date(nexusStatus.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${nexusStatus.message ? ` · ${nexusStatus.message}` : ''}`
            : 'Nexus · not used'}
        </div>
        {/* Match Display following the schedule (yellow/red): minutes between match starts, if Nexus doesn't list it */}
        {isDisplay && displaySyncState !== 'good' && nexusCycleMs === null && (
          <div className="status-item">
            <label>
              Match spacing:{' '}
              <input
                type="number"
                min="1"
                step="0.5"
                value={manualCycleMin}
                onChange={(e) => {
                  const v = parseFloat(e.target.value)
                  if (v > 0) { setManualCycleMin(v); storage.set('manualCycleMin', String(v)) }
                }}
              />{' '}min
            </label>
          </div>
        )}
      </div>

      {showResetConfirm && (
        <div className="modal-backdrop" onClick={() => setShowResetConfirm(false)}>
          <div className="modal-dialog" onClick={(e) => e.stopPropagation()} role="alertdialog" aria-modal="true">
            <h2>Reset the event?</h2>
            <p>
              This unloads the match schedule, team list, rankings, elimination and finals matches, and returns to
              the setup page. Press Start again to reload everything from Nexus.
            </p>
            <div className="modal-actions">
              <button className="back-button secondary-button" onClick={() => setShowResetConfirm(false)}>
                Cancel
              </button>
              <button className="sidebar-reset-confirm" onClick={handleResetEvent}>
                Reset
              </button>
            </div>
          </div>
        </div>
      )}
      {showHowTo && <HowToDialog onClose={() => setShowHowTo(false)} />}
    </div>
  )
}

export default App
