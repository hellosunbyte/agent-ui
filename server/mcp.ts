import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import type { Agent, McpInput, McpServer, McpStatus } from '../shared/types.ts'
import { jsonLines } from './adapters/util.ts'
import type { Json } from './adapters/util.ts'
import { childEnv, expandHome, findCommand } from './env.ts'
import { HttpError } from './http.ts'
import { runProcess } from './process.ts'
import type { RunningProcess } from './process.ts'
import type { Store } from './store.ts'

const LAUNCHER = fileURLToPath(new URL('./mcp-launch.ts', import.meta.url))
/** The first start of an `npx` server downloads it. */
const START_SECONDS = 60
const CHECK_MS = 75_000
const SIGN_IN_MS = 10 * 60_000
const POLL_MS = 600

const bad = (message: string) => new HttpError(400, message)
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max && !v.includes('\0')
const text = (v: unknown): string => (typeof v === 'string' ? v : '')

function pairs(value: unknown, name: RegExp, what: string): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad(`${what}s must be a list of names and values`)
  for (const [key, v] of Object.entries(value)) {
    if (!name.test(key)) throw bad(`"${key}" is not a valid ${what} name`)
    if (!isText(v, 100_000) || (what === 'header' && /[\r\n]/.test(v))) throw bad(`The value of ${key} is not valid`)
  }
  return value as Record<string, string>
}

function validate(input: any): McpInput {
  if (!input || typeof input !== 'object') throw bad('Expected an MCP server')
  const { name, command = '', args = [], env = {}, url = '', headers = {}, enabled = true } = input
  const id = typeof name === 'string' ? name.trim().replace(/\s+/g, '-') : ''
  // It becomes part of the tool names, for which the CLIs allow little else.
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(id) || id.includes('__')) throw bad('Give the server a short name of letters, numbers and dashes')
  if (typeof enabled !== 'boolean') throw bad('Choose whether the server is on')
  if (!isText(command, 1000) || !isText(url, 4000) || !command.trim() === !url.trim()) throw bad('Enter either a web address or a command')
  if (url.trim()) {
    const parsed = URL.canParse(url.trim()) ? new URL(url.trim()) : null
    if (parsed?.protocol !== 'https:' && parsed?.protocol !== 'http:') throw bad('The web address must start with https:// or http://')
    return { name: id, command: '', args: [], env: {}, url: parsed.href, headers: pairs(headers, /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/, 'header'), enabled }
  }
  if (command.includes('/') && !/^(\/|~\/)/.test(command.trim())) throw bad('Use a command name, or a full path starting with / or ~/')
  if (!Array.isArray(args) || args.length > 100 || !args.every((a) => isText(a, 10_000))) throw bad('Arguments must be a list of texts')
  return { name: id, command: command.trim(), args, env: pairs(env, /^[A-Za-z_][A-Za-z0-9_]*$/, 'environment variable'), url: '', headers: {}, enabled }
}

/** What to add when starting a CLI, so that it has the servers. */
export interface McpLaunch { args: string[]; env: Record<string, string> }

/** JSON strings are also valid TOML strings. */
const toml = (value: string) => JSON.stringify(value)

/** Codex takes them on the command line, which other programs can see: secrets go by environment variable instead. */
function codexLaunch(servers: McpServer[]): McpLaunch {
  const env: Record<string, string> = {}
  const secret = (value: string) => {
    const name = `AGENT_UI_MCP_SECRET_${Object.keys(env).length}`
    env[name] = value
    return name
  }
  const args = servers.flatMap((s) => {
    const fields = [`startup_timeout_sec=${START_SECONDS}`]
    if (s.url) {
      const headers = Object.entries(s.headers).map(([k, v]) => `${toml(k)}=${toml(secret(v))}`)
      fields.push(`url=${toml(s.url)}`, ...(headers.length ? [`env_http_headers={${headers.join(',')}}`] : []))
    } else {
      let command = [expandHome(s.command), ...s.args.map(expandHome)]
      if (Object.keys(s.env).length) {
        const variable = secret(JSON.stringify(s.env))
        command = [process.execPath, LAUNCHER, variable, ...command]
        fields.push(`env_vars=[${toml(variable)}]`)
      }
      fields.push(`command=${toml(command[0])}`, `args=[${command.slice(1).map(toml).join(',')}]`)
    }
    return ['-c', `mcp_servers.${s.name}={${fields.join(',')}}`]
  })
  return { args, env }
}

function claudeConfig(servers: McpServer[]): Json {
  return { mcpServers: Object.fromEntries(servers.map((s) => [s.name, s.url
    ? { type: /\/sse$/.test(new URL(s.url).pathname) ? 'sse' : 'http', url: s.url, headers: s.headers }
    : { type: 'stdio', command: expandHome(s.command), args: s.args.map(expandHome), env: s.env }])) }
}

const CLAUDE = ['-p', '--no-session-persistence', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--settings', '{"disableAllHooks":true}', '--strict-mcp-config']
const control = (id: string, request: Json): Json => ({ type: 'control_request', request_id: id, request })
const CODEX_HELLO: Json[] = [
  { jsonrpc: '2.0', id: 'init', method: 'initialize', params: { clientInfo: { name: 'agent-ui', version: '0.1.0' } } },
  { jsonrpc: '2.0', method: 'initialized' },
]

/** A CLI that is only asked about its servers. No message goes to the model. */
class Session {
  readonly child: RunningProcess
  private listener: (line: Json) => void = () => {}
  private readonly timers = new Set<NodeJS.Timeout>()

  constructor(agent: Agent, args: string[], extra: Record<string, string>) {
    const env = childEnv({ ...agent.env, ...extra })
    const command = findCommand(agent.command, env)
    if (!command) throw bad(`"${agent.command}" was not found on this computer`)
    const lines = jsonLines((line) => this.listener(line))
    this.child = runProcess({ command, args, env, cwd: homedir(), onStdout: lines.push })
    void this.child.done.then(() => this.timers.forEach(clearInterval))
  }

  send(...messages: Json[]): void {
    for (const m of messages) this.child.write(`${JSON.stringify(m)}\n`)
  }

  repeat(ms: number, message: Json): void {
    this.send(message)
    this.timers.add(setInterval(() => this.send(message), ms))
  }

  /** Until `handle` returns something. It keeps getting the lines after that. */
  wait<T>(ms: number, handle: (line: Json) => T | undefined): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new HttpError(504, 'It did not answer in time')), ms)
      this.listener = (line) => {
        try {
          const value = handle(line)
          if (value !== undefined) { clearTimeout(timer); resolve(value) }
        } catch (error) { clearTimeout(timer); reject(error as Error) }
      }
      void this.child.done.then((r) => {
        clearTimeout(timer)
        reject(new HttpError(502, r.spawnError || r.stderr.split('\n').at(-1) || 'It ended early'))
      })
    })
  }

  end(): void {
    this.timers.forEach(clearInterval)
    this.child.endInput()
    const stop = setTimeout(() => this.child.stop(), 1500)
    void this.child.done.then(() => clearTimeout(stop))
  }
}

/** The server list in a line from Claude, if it is one. */
function claudeServers(line: Json): Json[] | undefined {
  const list = line.type === 'control_response' && line.response?.request_id === 'status' ? line.response.response?.mcpServers : undefined
  return Array.isArray(list) ? list : undefined
}

export class Mcp {
  private readonly store: Store
  private servers: McpServer[] = []
  private readonly signIns = new Map<string, Session>()

  constructor(store: Store) { this.store = store }

  async init(): Promise<void> {
    for (const item of await this.store.loadList('mcp-servers')) {
      try {
        const id = (item as McpServer)?.id
        if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('bad id')
        this.servers.push({ id, ...validate(item) })
      } catch (error) {
        console.warn(`Skipping an MCP server: ${(error as Error).message}`)
      }
    }
    await this.store.saveMcpConfig(claudeConfig(this.enabled()))
  }

  list(): McpServer[] { return this.servers }
  private enabled(): McpServer[] { return this.servers.filter((s) => s.enabled) }

  async create(input: unknown): Promise<McpServer> {
    if (this.servers.length >= 50) throw bad('There can be at most 50 servers')
    const server = { id: randomUUID(), ...validate(input) }
    this.checkName(server)
    await this.save([...this.servers, server])
    return server
  }

  async update(id: string, input: unknown): Promise<McpServer> {
    this.require(id)
    const server = { id, ...validate(input) }
    this.checkName(server)
    await this.save(this.servers.map((s) => (s.id === id ? server : s)))
    return server
  }

  async remove(id: string): Promise<void> {
    this.require(id)
    await this.save(this.servers.filter((s) => s.id !== id))
  }

  private require(id: string): McpServer {
    const server = this.servers.find((s) => s.id === id)
    if (!server) throw new HttpError(404, 'This MCP server no longer exists')
    return server
  }

  private checkName(server: McpServer): void {
    if (this.servers.some((s) => s.id !== server.id && s.name.toLowerCase() === server.name.toLowerCase())) throw bad(`There is already a server named ${server.name}`)
  }

  private async save(next: McpServer[]): Promise<void> {
    this.servers = next
    await this.store.saveList('mcp-servers', next)
    await this.store.saveMcpConfig(claudeConfig(this.enabled()))
  }

  launch(agent: Agent): McpLaunch {
    const servers = this.enabled()
    if (!servers.length || agent.kind === 'generic') return { args: [], env: {} }
    return agent.kind === 'claude' ? { args: ['--mcp-config', this.store.mcpConfigFile], env: {} } : codexLaunch(servers)
  }

  private open(agent: Agent): Session {
    const { args, env } = this.launch(agent)
    return new Session(agent, agent.kind === 'claude' ? [...CLAUDE, ...args] : ['app-server', ...args], env)
  }

  /** Starts the agent with the servers that are on, and asks it how each one is doing. */
  async status(agent: Agent): Promise<McpStatus[]> {
    if (agent.kind === 'generic') throw bad(`${agent.name} cannot use MCP servers from here`)
    const servers = this.enabled()
    if (!servers.length) return []
    const session = this.open(agent)
    let found: Json[] = []
    try {
      if (agent.kind === 'claude') {
        session.send(control('init', { subtype: 'initialize' }))
        session.repeat(POLL_MS, control('status', { subtype: 'mcp_status' }))
        await session.wait(CHECK_MS, (line) => {
          found = claudeServers(line) ?? found
          return found.length && !found.some((s) => s.status === 'pending') ? true : undefined
        }).catch((error) => { if (!found.length) throw error }) // one that hangs must not hide the others
      } else {
        session.send(...CODEX_HELLO, { jsonrpc: '2.0', id: 'status', method: 'mcpServerStatus/list', params: { limit: 200 } })
        found = await session.wait(CHECK_MS, (line) => {
          if (line.id !== 'status') return undefined
          if (line.error) throw new HttpError(502, text(line.error.message) || 'Codex could not check the servers')
          return (Array.isArray(line.result?.data) ? line.result.data : []) as Json[]
        })
      }
    } finally {
      session.end()
    }
    const env = childEnv(agent.env)
    return servers.map((server): McpStatus => {
      const s = found.find((f) => f.name === server.name)
      const failed = (error: string): McpStatus => ({ serverId: server.id, status: 'failed', tools: [], error })
      if (server.command && !findCommand(server.command, env)) return failed(`“${server.command}” was not found on this computer`)
      if (!s) return failed(`${agent.name} did not start it`)
      if (s.status === 'needs-auth' || s.authStatus === 'notLoggedIn') return { serverId: server.id, status: 'sign-in', tools: [], error: '' }
      const connected = agent.kind === 'claude' ? s.status === 'connected' : !s.toolsError && !!s.serverInfo
      if (!connected) return failed(text(s.error) || text(s.toolsError) || (s.status === 'pending' ? 'It did not answer in time' : 'It could not be started'))
      const tools: string[] = Array.isArray(s.tools) ? s.tools.map((t: any) => text(t?.name)).filter(Boolean) : Object.keys(s.tools ?? {})
      return { serverId: server.id, status: 'connected', tools, error: '' }
    })
  }

  /**
   * Returns the page where the user signs in; '' if it turns out they already are.
   * The CLI stays up to receive the outcome, and keeps the sign-in with its own account data.
   */
  async signIn(agent: Agent, id: string): Promise<{ url: string }> {
    const server = this.require(id)
    if (agent.kind === 'generic' || !server.url || !server.enabled) throw bad('This server has no sign-in')
    const key = `${agent.id} ${id}`
    this.signIns.get(key)?.end()
    const session = this.open(agent)
    this.signIns.set(key, session)
    const expire = setTimeout(() => session.end(), SIGN_IN_MS)
    void session.child.done.then(() => {
      clearTimeout(expire)
      if (this.signIns.get(key) === session) this.signIns.delete(key)
    })
    try {
      let asked = false
      if (agent.kind === 'claude') {
        session.send(control('init', { subtype: 'initialize' }))
        session.repeat(POLL_MS, control('status', { subtype: 'mcp_status' }))
      } else {
        session.send(...CODEX_HELLO, { jsonrpc: '2.0', id: 'sign-in', method: 'mcpServer/oauth/login', params: { name: server.name } })
      }
      const url = await session.wait(CHECK_MS, (line) => {
        if (agent.kind === 'codex') {
          if (line.method === 'mcpServer/oauthLogin/completed') session.end()
          if (line.id !== 'sign-in') return undefined
          if (line.error) throw new HttpError(502, text(line.error.message) || 'Codex could not start the sign-in')
          return text(line.result?.authorizationUrl)
        }
        const status = claudeServers(line)?.find((s) => s.name === server.name)?.status
        if (status === 'connected') { session.end(); return '' }
        if (status && status !== 'pending' && !asked) {
          asked = true
          session.send(control('sign-in', { subtype: 'mcp_authenticate', serverName: server.name }))
        }
        if (line.type !== 'control_response' || line.response?.request_id !== 'sign-in') return undefined
        if (line.response.subtype === 'error') throw new HttpError(502, text(line.response.error) || 'Claude could not start the sign-in')
        return text(line.response.response?.authUrl)
      })
      // It comes from the MCP server's side, and the page will open it.
      if (url && !/^https?:\/\//i.test(url)) throw new HttpError(502, 'The server gave an unusable sign-in address')
      return { url }
    } catch (error) {
      session.end()
      throw error
    }
  }

  close(): void {
    for (const session of this.signIns.values()) session.child.stop()
  }
}
