import { homedir } from 'node:os'
import type { Agent, AgentUsage, UsageWindow } from '../shared/types.ts'
import { jsonLines } from './adapters/util.ts'
import type { Json } from './adapters/util.ts'
import { childEnv, findCommand } from './env.ts'
import { HttpError } from './http.ts'
import { runProcess } from './process.ts'

const FRESH_MS = 60_000
/** Even an explicit refresh starts no new check this soon after the last one. */
const MIN_AGE_MS = 5_000
const TIMEOUT_MS = 20_000

const text = (v: unknown): string => (typeof v === 'string' ? v : '')
const percent = (v: unknown): number => Math.min(100, Math.max(0, Math.round(Number(v) || 0)))

/** Starts the CLI, sends the requests, and collects one answer for each id. No message goes to the model. */
async function ask(agent: Agent, args: string[], requests: Json[], ids: string[], answer: (line: Json) => { id: string; value?: Json; error?: string } | null): Promise<Record<string, Json>> {
  const env = childEnv(agent.env)
  const command = findCommand(agent.command, env)
  if (!command) throw new HttpError(400, `"${agent.command}" was not found on this computer`)
  const answers: Record<string, Json> = {}
  let failure = ''
  let finish = () => {}
  const complete = new Promise<void>((resolve) => { finish = resolve })
  const lines = jsonLines((line) => {
    const a = answer(line)
    if (!a || !ids.includes(a.id)) return
    if (a.error !== undefined) failure ||= a.error || 'Unknown error'
    else answers[a.id] = a.value ?? {}
    if (failure || ids.every((id) => id in answers)) finish()
  })
  const child = runProcess({ command, args, env, cwd: homedir(), onStdout: lines.push })
  child.write(requests.map((r) => `${JSON.stringify(r)}\n`).join(''))
  const timer = setTimeout(() => { failure ||= 'it did not answer in time'; finish() }, TIMEOUT_MS)
  void child.done.then((r) => { failure ||= r.spawnError || r.stderr.split('\n').at(-1) || 'it ended early'; finish() })
  await complete
  clearTimeout(timer)
  const answered = ids.every((id) => id in answers)
  child.endInput()
  const stop = setTimeout(() => child.stop(), 2000) // normally it ends by itself now
  void child.done.then(() => clearTimeout(stop))
  if (!answered) throw new HttpError(502, `Could not read the usage of ${agent.name}: ${failure}`)
  return answers
}

function claudeWindows(limits: Json): UsageWindow[] {
  const when = (v: unknown) => Date.parse(text(v)) || null
  if (Array.isArray(limits.limits)) {
    return limits.limits.filter((l: any) => l && typeof l.kind === 'string').map((l: any): UsageWindow => {
      const scope = text(l.scope?.model?.display_name) || text(l.scope?.display_name) || l.kind.replace(/^weekly_/, '').replaceAll('_', ' ')
      const label = l.kind === 'session' ? '5-hour' : l.kind === 'weekly_all' ? 'Weekly' : l.group === 'weekly' ? `Weekly (${scope})` : scope
      return { label, percent: percent(l.percent), resetsAt: when(l.resets_at) }
    })
  }
  return ([['5-hour', limits.five_hour], ['Weekly', limits.seven_day]] as [string, Json | null][])
    .flatMap(([label, w]) => (w ? [{ label, percent: percent(w.utilization), resetsAt: when(w.resets_at) }] : []))
}

async function claudeUsage(agent: Agent): Promise<AgentUsage> {
  const request = (id: string, subtype: string) => ({ type: 'control_request', request_id: id, request: { subtype } })
  // Safe mode: the user's hooks, plugins and MCP servers have no part in this.
  const { init, usage } = await ask(agent,
    ['-p', '--safe-mode', '--no-session-persistence', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
    [request('init', 'initialize'), request('usage', 'get_usage')], ['init', 'usage'],
    (line) => (line.type !== 'control_response' ? null : {
      id: text(line.response?.request_id), value: line.response?.response,
      ...(line.response?.subtype === 'error' && { error: text(line.response.error) }),
    }))
  return {
    account: text(init.account?.email), plan: text(init.account?.subscriptionType) || text(usage.subscription_type),
    windows: usage.rate_limits ? claudeWindows(usage.rate_limits) : [], checkedAt: Date.now(),
  }
}

function windowName(minutes: unknown): string {
  if (typeof minutes !== 'number' || minutes <= 0) return 'Plan limit'
  if (minutes === 7 * 1440) return 'Weekly'
  if (minutes >= 28 * 1440 && minutes <= 31 * 1440) return 'Monthly'
  return minutes % 1440 === 0 ? `${minutes / 1440}-day` : minutes % 60 === 0 ? `${minutes / 60}-hour` : `${minutes}-minute`
}

async function codexUsage(agent: Agent): Promise<AgentUsage> {
  const { account, limits } = await ask(agent, ['app-server'], [
    { jsonrpc: '2.0', id: 'init', method: 'initialize', params: { clientInfo: { name: 'agent-ui', version: '0.1.0' } } },
    { jsonrpc: '2.0', method: 'initialized' },
    { jsonrpc: '2.0', id: 'account', method: 'account/read', params: {} },
    { jsonrpc: '2.0', id: 'limits', method: 'account/rateLimits/read' },
  ], ['account', 'limits'], (line) => (line.id === undefined ? null : {
    id: String(line.id), value: line.result, ...(line.error && { error: text(line.error.message) }),
  }))
  const byId = Object.values(limits.rateLimitsByLimitId ?? {}) as Json[]
  const windows = (byId.length ? byId : [limits.rateLimits ?? {}]).flatMap((l) => [l?.primary, l?.secondary].filter(Boolean).map((w: Json): UsageWindow => ({
    label: windowName(w.windowDurationMins) + (text(l.limitName) && ` (${l.limitName})`),
    percent: percent(w.usedPercent), resetsAt: typeof w.resetsAt === 'number' ? w.resetsAt * 1000 : null,
  })))
  const plan = text(account.account?.planType)
  return { account: text(account.account?.email), plan: plan && `ChatGPT ${plan[0].toUpperCase()}${plan.slice(1)}`, windows, checkedAt: Date.now() }
}

export class Usage {
  private readonly cache = new Map<string, { at: number; value: Promise<AgentUsage> }>()

  get(agent: Agent, refresh: boolean): Promise<AgentUsage> {
    if (agent.kind === 'generic') return Promise.reject(new HttpError(400, `${agent.name} does not report its usage`))
    const cached = this.cache.get(agent.id)
    if (cached && Date.now() - cached.at < (refresh ? MIN_AGE_MS : FRESH_MS)) return cached.value
    const value = agent.kind === 'claude' ? claudeUsage(agent) : codexUsage(agent)
    const entry = { at: Date.now(), value }
    this.cache.set(agent.id, entry)
    value.catch(() => { if (this.cache.get(agent.id) === entry) this.cache.delete(agent.id) })
    return value
  }
}
