import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type { Agent, AgentInput, PermissionMode, PermissionModeOption } from '../shared/types.ts'
import { childEnv, findCommand } from './env.ts'
import { HttpError } from './http.ts'
import type { Store } from './store.ts'

const CLAUDE_MODES: PermissionModeOption[] = [
  { id: 'ask', label: 'Ask first', description: 'Asks you before editing files or running commands, except those your Claude settings already allow.' },
  { id: 'auto-edit', label: 'Edit files freely', description: 'Edits files in the folder without asking. Still asks before other commands.' },
  { id: 'auto', label: 'Auto', description: 'Claude checks each action itself: safe ones run without asking, risky ones are blocked or you are asked. It can make mistakes.' },
  { id: 'plan', label: 'Plan only', description: 'Reads and proposes a plan. Asks you before it starts making changes.' },
  { id: 'full', label: 'Full access', description: 'Never asks. Can run any command and change or delete any file your user account can, not only in this folder. There is no sandbox.' },
]
const CODEX_MODES: PermissionModeOption[] = [
  { id: 'ask', label: 'Read only', description: 'Can read files and run commands that change nothing. Codex cannot ask for approval here, so anything else is blocked. MCP servers are not limited by this.' },
  { id: 'auto-edit', label: 'Edit files in folder', description: 'Can edit files and run commands inside this folder without asking. Changes elsewhere and network access are normally blocked. MCP servers are not limited by this.' },
  { id: 'full', label: 'Full access', description: 'Never asks. Can run any command and change or delete any file your user account can, with network access. There is no sandbox.' },
]
const GENERIC_MODES: PermissionModeOption[] = [
  { id: 'ask', label: 'Agent default', description: 'The CLI applies its own rules. Agent UI cannot see or limit what it does.' },
]

const EFFORTS: Record<string, { label: string; description: string }> = {
  low: { label: 'Low', description: 'Quickest answers, little thinking' },
  medium: { label: 'Medium', description: 'Balances speed and thinking' },
  high: { label: 'High', description: 'Thinks more, for harder problems' },
  xhigh: { label: 'Extra high', description: 'Thinks a lot. Slower, and uses more of your limit' },
  max: { label: 'Max', description: 'Thinks the most. Slowest, and uses the most of your limit' },
}
const effort = (id: string, description?: string) => ({
  id, ...(EFFORTS[id] ?? { label: id[0].toUpperCase() + id.slice(1), ...(description && { description }) }),
})
const CLAUDE_EFFORTS = Object.keys(EFFORTS).map((id) => effort(id))
const plainModel = (id: string) => ({ id, label: id, efforts: [] })

const none = { env: {}, models: [], defaultModel: '', custom: false, hidden: false }

async function claudeAgents(): Promise<Agent[]> {
  const base = {
    ...none, kind: 'claude' as const, command: 'claude', args: [], permissionModes: CLAUDE_MODES, hasHistory: true, available: false,
    models: [{ id: '', label: 'Default', efforts: CLAUDE_EFFORTS }, ...['opus', 'sonnet', 'haiku', 'fable'].map((id) => ({ id, label: id[0].toUpperCase() + id.slice(1), efforts: CLAUDE_EFFORTS }))],
  }
  const agents: Agent[] = [{ ...base, id: 'claude-default', name: 'Claude' }]
  const names = new Set(['Claude'])
  const entries = await readdir(homedir()).catch(() => [] as string[])
  for (const dir of entries.sort()) {
    if (!/^\.claude[-A-Za-z0-9_]+$/.test(dir)) continue
    const full = path.join(homedir(), dir)
    if (!existsSync(path.join(full, '.claude.json'))) continue
    const profile = dir.slice('.claude'.length).replace(/^[-_]+/, '')
    let name = profile ? `Claude (${profile})` : `Claude (${dir})`
    if (names.has(name)) name = `Claude (${dir})`
    names.add(name)
    const id = dir.slice(1)
    agents.push({ ...base, id: id === 'claude-default' ? 'claude-default-profile' : id, name, env: { CLAUDE_CONFIG_DIR: full } })
  }
  return agents
}

async function codexAgent(): Promise<Agent> {
  const dir = path.join(homedir(), '.codex')
  let models: Agent['models'] = []
  try {
    const cache = JSON.parse(await readFile(path.join(dir, 'models_cache.json'), 'utf8'))
    models = cache.models.filter((m: any) => typeof m?.slug === 'string' && m.visibility === 'list')
      .map((m: any) => ({
        id: m.slug, label: typeof m.display_name === 'string' ? m.display_name : m.slug,
        efforts: (Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : [])
          .filter((l: any) => typeof l?.effort === 'string' && /^[a-z]+$/.test(l.effort)).map((l: any) => effort(l.effort, l.description)),
      }))
  } catch {}
  const config = await readFile(path.join(dir, 'config.toml'), 'utf8').catch(() => '')
  const topLevel = config.split(/^\s*\[/m, 1)[0]
  const configured = /^\s*model\s*=\s*(["'])(.*?)\1/m.exec(topLevel)?.[2]
  return {
    ...none, id: 'codex', name: 'Codex', kind: 'codex', command: 'codex', args: [], models, permissionModes: CODEX_MODES, hasHistory: true, available: false,
    // A configured model missing from the list is one this account cannot use.
    defaultModel: models.find((m) => m.id === configured)?.id ?? models[0]?.id ?? '',
  }
}

async function ollamaAgent(base: Omit<Agent, 'id' | 'name' | 'command' | 'args'>): Promise<Agent | null> {
  try {
    const response = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(1000) })
    const { models: found } = await response.json() as { models: any[] }
    const models = found.filter((m) => typeof m?.name === 'string' && (!Array.isArray(m.capabilities) || m.capabilities.includes('completion')))
      .map((m) => plainModel(m.name))
    return models.length ? { ...base, id: 'ollama', name: 'Ollama', command: 'ollama', args: ['run', '{model}'], models, defaultModel: models[0].id } : null
  } catch {
    return null // not running
  }
}

async function presetAgents(): Promise<Agent[]> {
  const base = { ...none, kind: 'generic' as const, permissionModes: GENERIC_MODES, hasHistory: false, available: true }
  const env = childEnv()
  const agents: Agent[] = []
  if (findCommand('ollama', env)) {
    const ollama = await ollamaAgent(base)
    if (ollama) agents.push(ollama)
  }
  for (const [id, name, args] of [
    ['copilot', 'GitHub Copilot', ['-p', '{prompt}']],
    ['gemini', 'Gemini', ['-p', '{prompt}']],
    ['opencode', 'OpenCode', ['run', '{prompt}']],
    ['aider', 'Aider', ['--message', '{prompt}', '--yes-always']],
  ] as const) {
    if (findCommand(id, env)) agents.push({ ...base, id, name, command: id, args: [...args] })
  }
  return agents
}

type SavedAgent = Required<AgentInput> & { id: string }

const bad = (message: string) => new HttpError(400, message)
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max && !v.includes('\0')
export const isModelId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][\w.:/@[\]+-]{0,199}$/.test(v)

function validate(input: any): Required<AgentInput> {
  if (!input || typeof input !== 'object') throw bad('Expected an agent')
  const { name, command, args, env = {}, models = [] } = input
  if (!isText(name, 80) || !name.trim()) throw bad('Give the agent a name (at most 80 characters)')
  if (!isText(command, 1000) || !command.trim()) throw bad('Enter the command that starts the agent')
  if (command.includes('/') && !/^(\/|~\/)/.test(command.trim())) throw bad('Use a command name, or a full path starting with / or ~/')
  if (!Array.isArray(args) || args.length > 100 || !args.every((a) => isText(a, 10_000))) throw bad('Arguments must be a list of texts')
  if (!env || typeof env !== 'object' || Array.isArray(env)) throw bad('Environment must be a list of names and values')
  for (const [key, value] of Object.entries(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw bad(`"${key}" is not a valid environment variable name`)
    if (!isText(value, 100_000)) throw bad(`The value of ${key} must be text`)
  }
  if (!Array.isArray(models) || models.length > 200) throw bad('Models must be a list of names')
  const wrong = models.find((m) => !isModelId(m))
  if (wrong !== undefined) throw bad(`"${wrong}" is not a valid model name`)
  if (args.some((a) => a.includes('{model}')) && !models.length) throw bad('The arguments use {model}, so add at least one model')
  return { name: name.trim(), command: command.trim(), args, env, models: [...new Set<string>(models)] }
}

function customAgent(saved: SavedAgent): Agent {
  return {
    id: saved.id, name: saved.name, kind: 'generic', command: saved.command, args: saved.args, env: saved.env,
    models: saved.models.map(plainModel), defaultModel: saved.models[0] ?? '',
    permissionModes: GENERIC_MODES, available: false, custom: true, hasHistory: false, hidden: false,
  }
}

export class Agents {
  private readonly store: Store
  private saved: SavedAgent[] = []
  private hidden = new Set<string>()
  private known = new Map<string, Agent>()

  constructor(store: Store) { this.store = store }

  async init(): Promise<void> {
    for (const item of await this.store.loadList('agents')) {
      try {
        const id = (item as SavedAgent)?.id
        if (typeof id !== 'string' || !/^custom-[0-9a-f-]+$/.test(id)) throw new Error('bad id')
        this.saved.push({ id, ...validate(item) })
      } catch (error) {
        console.warn(`Skipping a custom agent: ${(error as Error).message}`)
      }
    }
    this.hidden = new Set((await this.store.loadList('hidden-agents')).filter((id) => typeof id === 'string'))
    await this.list()
  }

  /** Looks again each time, so newly installed CLIs and models show up. */
  async list(): Promise<Agent[]> {
    const [claude, codex, presets] = await Promise.all([claudeAgents(), codexAgent(), presetAgents()])
    const agents = [...claude, codex, ...presets, ...this.saved.map(customAgent)]
      .map((a) => ({ ...a, hidden: this.hidden.has(a.id), available: findCommand(a.command, childEnv(a.env)) !== null }))
      .filter((a) => a.available || a.custom || a.id === 'claude-default' || a.id === 'codex')
    this.known = new Map(agents.map((a) => [a.id, a]))
    return agents
  }

  /** As of the last look. */
  peek(id: string): Agent | undefined { return this.known.get(id) }

  async get(id: unknown): Promise<Agent> {
    if (typeof id !== 'string') throw bad('Choose an agent')
    const agent = this.known.get(id) ?? (await this.list()).find((a) => a.id === id)
    if (!agent) throw new HttpError(404, 'This agent no longer exists or is not installed')
    return agent
  }

  async create(input: unknown): Promise<Agent> {
    const saved = { id: `custom-${randomUUID()}`, ...validate(input) }
    await this.save([...this.saved, saved])
    return this.get(saved.id)
  }

  async update(id: string, input: unknown): Promise<Agent> {
    await this.requireCustom(id)
    const next = { id, ...validate(input) }
    await this.save(this.saved.map((a) => (a.id === id ? next : a)))
    return this.get(id)
  }

  async setHidden(id: string, hidden: unknown): Promise<Agent> {
    if (typeof hidden !== 'boolean') throw bad('Choose whether to hide the agent')
    await this.get(id)
    if (hidden) this.hidden.add(id)
    else this.hidden.delete(id)
    await this.store.saveList('hidden-agents', [...this.hidden])
    await this.list()
    return this.get(id)
  }

  async remove(id: string): Promise<void> {
    await this.requireCustom(id)
    await this.save(this.saved.filter((a) => a.id !== id))
  }

  private async requireCustom(id: string): Promise<void> {
    if (this.saved.some((a) => a.id === id)) return
    await this.get(id)
    throw new HttpError(403, 'Built-in agents cannot be changed')
  }

  private async save(next: SavedAgent[]): Promise<void> {
    this.saved = next
    await this.store.saveList('agents', next)
    await this.list()
  }
}

export function checkModel(agent: Agent, model: unknown): string {
  if (model === undefined) return agent.defaultModel
  const optional = !agent.models.length || agent.kind === 'codex'
  if (typeof model === 'string' && (agent.models.some((m) => m.id === model) || (model === '' && optional))) return model
  throw bad(`${agent.name} does not offer this model`)
}

export function checkEffort(agent: Agent, model: string, value: unknown): string {
  if (value === undefined || value === '') return ''
  const found = agent.models.find((m) => m.id === model)?.efforts.find((e) => e.id === value)
  if (!found) throw bad('This model does not offer this thinking level')
  return found.id
}

export function checkMode(agent: Agent, mode: unknown): PermissionMode {
  if (mode === undefined) return agent.permissionModes[0].id
  const found = agent.permissionModes.find((m) => m.id === mode)
  if (!found) throw bad(`${agent.name} does not offer this permission mode`)
  return found.id
}
