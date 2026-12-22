import { Gauge, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Agent, AgentUsage, Tokens } from '../../shared/types.ts'
import { api, errorText } from '../lib/api.ts'
import { resetText, timeAgo } from '../lib/dates.ts'

const RECHECK_MS = 5 * 60_000
/** Last known values, so that switching chats shows them at once. */
const known = new Map<string, AgentUsage>()

const level = (percent: number) => (percent >= 90 ? 'high' : percent >= 75 ? 'raised' : '')
const count = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })

/** Mount it per agent (key={agent.id}). `running`: a finished reply is followed by a new check. */
export function UsagePanel({ agent, running = false, tokens }: { agent: Agent; running?: boolean; tokens?: Tokens | null }) {
  const reports = agent.kind !== 'generic'
  const [usage, setUsage] = useState(known.get(agent.id))
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const load = useCallback(async (refresh: boolean) => {
    setLoading(true)
    try {
      const u = await api.usage(agent.id, refresh)
      known.set(agent.id, u)
      if (alive.current) { setUsage(u); setError('') }
    } catch (e) {
      if (alive.current) setError(errorText(e))
    }
    if (alive.current) setLoading(false)
  }, [agent.id])

  const wasRunning = useRef(false)
  const available = agent.available
  useEffect(() => {
    if (!reports || !available) return
    if (!running) void load(wasRunning.current)
    wasRunning.current = running
    const timer = setInterval(() => { if (!document.hidden) void load(false) }, RECHECK_MS)
    return () => clearInterval(timer)
  }, [reports, available, running, load])

  const windows = usage?.windows ?? []
  const top = windows.reduce((a, w) => Math.max(a, w.percent), 0)
  const summary = windows.map((w) => `${w.label} ${w.percent}%`).join(', ')
  return <>
    <button className={`btn quiet usage-btn ${level(top)}`} popoverTarget="usage-panel" aria-label={`Usage of ${agent.name}${summary && `: ${summary}`}`} title="Usage of this account">
      <Gauge size={16} />
      {windows.length ? <>
        <span className="usage-all">{windows.slice(0, 2).map((w) => <span key={w.label} className={level(w.percent)}>{w.label} <b>{w.percent}%</b></span>)}</span>
        <b className="usage-top">{top}%</b>
      </> : <span>Usage</span>}
    </button>
    <div id="usage-panel" popover="auto" className="usage-panel" role="dialog" aria-label="Usage">
      <header>
        <div className="grow">
          <h2>{agent.name}</h2>
          {usage && <p className="hint">{[usage.account, usage.plan].filter(Boolean).join(' · ')}</p>}
        </div>
        {reports && (
          <button className="icon-btn small" aria-label="Check again" title="Check again" disabled={loading} onClick={() => load(true)}>
            <RefreshCw size={15} className={loading ? 'turning' : ''} />
          </button>
        )}
      </header>
      {windows.map((w) => (
        <div key={w.label} className={`usage-window ${level(w.percent)}`}>
          <div><span>{w.label} limit</span><b>{w.percent}% used</b></div>
          <div className="usage-bar" role="progressbar" aria-label={`${w.label} limit`} aria-valuenow={w.percent} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${w.percent}%` }} /></div>
          {w.resetsAt !== null && <small>{resetText(w.resetsAt)}</small>}
        </div>
      ))}
      {!reports && <p className="hint">{agent.name} doesn't report how much you have used.</p>}
      {reports && usage && !windows.length && <p className="hint">This account has no plan limits to show.</p>}
      {reports && !usage && !error && <p className="hint">Checking…</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {tokens && (
        <div className="usage-chat">
          <h3>This chat</h3>
          <p><span>Tokens read</span><b>{count.format(tokens.input)}</b></p>
          <p><span>Tokens written</span><b>{count.format(tokens.output)}</b></p>
          <small>The agent reads the whole chat again at every step, so long chats use more.</small>
        </div>
      )}
      {usage && <small className="usage-checked">Limits cover everything you do with this account, not only this chat. Checked {timeAgo(usage.checkedAt)}.</small>}
    </div>
  </>
}
