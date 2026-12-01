import { useEffect, useState, type ReactNode } from 'react'

type HowToDialogProps = {
  onClose: () => void
}

/* ---------- Small animated illustrations (pure CSS, see .howto-* in App.css) ---------- */

function RolesVisual() {
  return (
    <div className="howto-visual howto-roles">
      <div className="howto-role">
        <div className="howto-device howto-broadcaster">🎛️</div>
        <span>Scoring Table</span>
        <small>only one</small>
      </div>
      <div className="howto-waves">
        <span /><span /><span />
      </div>
      <div className="howto-role">
        <div className="howto-screens">
          {[0, 1, 2].map(i => (
            <div key={i} className="howto-device howto-screen" style={{ animationDelay: `${0.4 + i * 0.25}s` }}>📺</div>
          ))}
        </div>
        <span>Display Matches</span>
        <small>follow along</small>
      </div>
      <div className="howto-role howto-role-sep">
        <div className="howto-device">🏆</div>
        <span>Ranking Display</span>
        <small>Nexus leaderboard</small>
      </div>
    </div>
  )
}

function StartVisual() {
  return (
    <div className="howto-visual">
      <div className="howto-mock-input">
        <span className="howto-typing">/region/massachusetts/event/melrose</span>
      </div>
      <div className="howto-mock-select">Display Matches ▾</div>
      <div className="howto-mock-button howto-press">Start</div>
    </div>
  )
}

function MatchesVisual() {
  const [match, setMatch] = useState(1)
  useEffect(() => {
    const id = setInterval(() => setMatch(m => (m % 4) + 1), 1600)
    return () => clearInterval(id)
  }, [])
  return (
    <div className="howto-visual">
      <div className="howto-mock-button howto-press-loop">Next Match</div>
      <div className="howto-tables" key={match}>
        {(['red', 'green', 'blue'] as const).map(c => (
          <div key={c} className="howto-table howto-pop">
            <div className={`howto-table-label howto-${c}`}>{c[0].toUpperCase()}</div>
            <div className="howto-table-match">Match #{match}</div>
          </div>
        ))}
      </div>
    </div>
  )
}

function SidebarVisual() {
  const stages = ['Setup', 'Qualifying Matches', 'Rankings', 'Elimination Matches', 'Finals']
  const [current, setCurrent] = useState(1)
  useEffect(() => {
    const id = setInterval(() => setCurrent(c => (c % (stages.length - 1)) + 1), 1500)
    return () => clearInterval(id)
  }, [stages.length])
  return (
    <div className="howto-visual">
      <div className="howto-mock-sidebar">
        {stages.map((s, i) => (
          <div key={s} className={`howto-mock-stage ${i < current ? 'done' : ''} ${i === current ? 'current' : ''}`}>
            <span className="howto-mock-stage-dot" />
            {s}
          </div>
        ))}
        <div className="howto-mock-reset">⟲ Reset</div>
      </div>
    </div>
  )
}

function PlayoffsVisual() {
  const rows = ['Team A', 'Team B', 'Team C', 'Team D']
  return (
    <div className="howto-visual">
      <div className="howto-mock-button howto-press">Reload Rankings from Nexus</div>
      <div className="howto-rankings">
        {rows.map((t, i) => (
          <div key={t} className="howto-rank-row" style={{ animationDelay: `${0.6 + i * 0.2}s` }}>
            <span className="howto-rank">#{i + 1}</span>
            <span>{t}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function SyncVisual() {
  const states = [
    { dot: 'good', text: 'Synced to Scoring Table · last update 1m ago', spacing: false },
    { dot: 'warn', text: 'Waiting for Scoring Table · using schedule times', spacing: true },
    { dot: 'bad', text: 'Not connected to Scoring Table · using schedule times', spacing: true }
  ]
  const [i, setI] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setI(n => (n + 1) % states.length), 2200)
    return () => clearInterval(id)
  }, [states.length])
  const st = states[i]
  return (
    <div className="howto-visual">
      <div className="howto-mock-screen howto-sync-screen">
        <div className="howto-mock-match">{st.spacing ? 'Match #7 (by the clock)' : 'Match #7'}</div>
        <div className="howto-mock-statusbar" key={i}>
          <span className={`status-dot ${st.dot}`} /> {st.text}
          {st.spacing && <span className="howto-mock-spacing">Match spacing: <b>10</b> min</span>}
        </div>
      </div>
      <div className="howto-legend">
        <span><span className="status-dot good" /> following Scoring Table</span>
        <span><span className="status-dot warn" /> nothing for 15 min</span>
        <span><span className="status-dot bad" /> not connected</span>
      </div>
    </div>
  )
}

function KeysVisual() {
  return (
    <div className="howto-visual">
      <div className="howto-keys howto-keys-big">
        <span><kbd className="howto-press-loop">Esc</kbd> this guide</span>
        <span><kbd>Space</kbd> confetti 🎉</span>
      </div>
    </div>
  )
}

/* ---------- Steps, in the order an event happens ---------- */

const STEPS: { title: string; visual: ReactNode; text: ReactNode }[] = [
    {
    title: 'Start the event',
    visual: <StartVisual />,
    text: <>
      Enter the event's Nexus path (the part after fll.nexus in its URL), choose a User Type, and press Start.
      Teams and the match schedule load from Nexus. <b>Ranking Display</b> gets a link to the leaderboard instead.
    </>
  },
  {
    title: 'Pick a User Type',
    visual: <RolesVisual />,
    text: <>
      <b>Scoring Table</b>: the one computer that runs the matches.<br /><b>Display Matches</b>: pit and audience
      screens that follow the Scoring Table.<br /><b>Ranking Display</b>: opens the live Nexus leaderboard.
    </>
  },
  {
    title: 'Run the matches',
    visual: <MatchesVisual />,
    text: <>
      <b>Scoring Table</b>: press Next Match, or type a number in Current Match.<br />Every <b>Display Matches</b> screen
      updates within a second or two.
    </>
  },
  {
    title: 'Event timeline',
    visual: <SidebarVisual />,
    text: <>
      <b>Scoring Table</b> only: the sidebar shows every stage of the event. Click a stage to jump to it; « collapses
      the sidebar. Reset (at the bottom) unloads everything and returns to setup.
    </>
  },
  {
    title: 'Playoffs',
    visual: <PlayoffsVisual />,
    text: <>
      <b>Scoring Table</b> only: Go To Eliminations pulls rankings from Nexus. Reload once the final scores are in, then
      press Start Elimination Matches.<br /><b>Display Matches</b> screens show a waiting page until then.
    </>
  },
  {
    title: 'Status bar',
    visual: <SyncVisual />,
    text: <>
      Green means following the Scoring Table heartbeat is broadcasting or recieved. Yellow (nothing for 15 min) or red (not
      connected) means the screen picks the match by the schedule's times; Set Match spacing to automatically increment the 
      matches after a set number of minutes.
    </>
  },
  {
    title: 'Shortcuts',
    visual: <KeysVisual />,
    text: <>Press Esc on any screen to open or close this guide. Press Space for a fun surprise :)</>
  }
]

export function HowToDialog({ onClose }: HowToDialogProps) {
  const [step, setStep] = useState(0)
  const last = STEPS.length - 1

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') setStep(s => Math.min(s + 1, last))
      if (e.key === 'ArrowLeft') setStep(s => Math.max(s - 1, 0))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [last])

  const current = STEPS[step]

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-dialog how-to-dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <button className="modal-close" onClick={onClose} title="Close (Esc)">×</button>
        <div className="howto-step-count">How To · Step {step + 1} of {STEPS.length}</div>
        <h2>{current.title}</h2>

        {/* key restarts the animations each time the step changes */}
        <div className="howto-stage" key={step}>{current.visual}</div>

        <p className="howto-text">{current.text}</p>

        <div className="howto-nav">
          <button
            className="back-button secondary-button"
            onClick={() => setStep(s => s - 1)}
            style={{ visibility: step === 0 ? 'hidden' : 'visible' }}
          >
            Back
          </button>
          <div className="howto-dots">
            {STEPS.map((s, i) => (
              <button
                key={s.title}
                className={`howto-dot-btn ${i === step ? 'active' : ''} ${i < step ? 'done' : ''}`}
                onClick={() => setStep(i)}
                aria-label={`Step ${i + 1}: ${s.title}`}
              />
            ))}
          </div>
          <button
            className="elimination-button secondary-button"
            onClick={() => (step === last ? onClose() : setStep(s => s + 1))}
          >
            {step === last ? 'Done' : 'Next'}
          </button>
        </div>
      </div>
    </div>
  )
}
