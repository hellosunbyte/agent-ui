import type {
  Agent, AgentInput, AgentUsage, Conversation, ConversationSummary, CreateConversation, DirectoryListing,
  McpInput, McpServer, McpStatus, PermissionMode, PermissionReply, SendMessage, TerminalSession, Workspace,
} from '../../shared/types.ts'

export class ApiError extends Error {
  /** 0 means the server could not be reached at all. */
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export const isUnreachable = (e: unknown) => e instanceof ApiError && e.status === 0
export const errorText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Something went wrong.')

const UNREACHABLE = "Can't reach Agent UI on this computer. Check that it is still running."

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(UNREACHABLE, 0)
  }
  const data: unknown = await res.json().catch(() => undefined)
  if (res.ok && data !== undefined) return data as T
  const message = data && typeof data === 'object' && 'error' in data ? String(data.error) : ''
  // A 5xx without our JSON comes from a proxy in front of a stopped server.
  if (!message && res.status >= 500) throw new ApiError(UNREACHABLE, 0)
  throw new ApiError(message || 'Something went wrong. Please try again.', res.status)
}

const enc = encodeURIComponent

export const api = {
  agents: () => request<Agent[]>('GET', '/agents'),
  addAgent: (input: AgentInput) => request<Agent>('POST', '/agents', input),
  updateAgent: (id: string, input: AgentInput) => request<Agent>('PUT', `/agents/${enc(id)}`, input),
  usage: (id: string, refresh: boolean) => request<AgentUsage>('GET', `/agents/${enc(id)}/usage${refresh ? '?refresh=1' : ''}`),
  hideAgent: (id: string, hidden: boolean) => request<Agent>('PUT', `/agents/${enc(id)}/hidden`, { hidden }),
  deleteAgent: (id: string) => request<{ ok: true }>('DELETE', `/agents/${enc(id)}`),

  mcpServers: () => request<McpServer[]>('GET', '/mcp'),
  addMcp: (input: McpInput) => request<McpServer>('POST', '/mcp', input),
  updateMcp: (id: string, input: McpInput) => request<McpServer>('PUT', `/mcp/${enc(id)}`, input),
  deleteMcp: (id: string) => request<{ ok: true }>('DELETE', `/mcp/${enc(id)}`),
  mcpStatus: (agentId: string) => request<McpStatus[]>('GET', `/agents/${enc(agentId)}/mcp`),
  mcpSignIn: (agentId: string, id: string) => request<{ url: string }>('POST', `/agents/${enc(agentId)}/mcp/${enc(id)}`, {}),

  conversations: () => request<ConversationSummary[]>('GET', '/conversations'),
  conversation: (id: string) => request<Conversation>('GET', `/conversations/${enc(id)}`),
  create: (input: CreateConversation) => request<Conversation>('POST', '/conversations', input),
  patch: (id: string, changes: { title?: string; model?: string; effort?: string; permissionMode?: PermissionMode; cwd?: string; copyFiles?: boolean }) =>
    request<ConversationSummary>('PATCH', `/conversations/${enc(id)}`, changes),
  remove: (id: string) => request<{ ok: true }>('DELETE', `/conversations/${enc(id)}`),
  send: (id: string, message: SendMessage) => request<{ ok: true }>('POST', `/conversations/${enc(id)}/messages`, message),
  stop: (id: string) => request<{ ok: true }>('POST', `/conversations/${enc(id)}/stop`, {}),
  reply: (id: string, requestId: string, reply: PermissionReply) =>
    request<{ ok: true }>('POST', `/conversations/${enc(id)}/permissions/${enc(requestId)}`, reply),
  eventsUrl: (id: string) => `/api/conversations/${enc(id)}/events`,

  terminalSessions: (agentId: string) => request<TerminalSession[]>('GET', `/terminal-sessions?agentId=${enc(agentId)}`),
  importSession: (agentId: string, sessionId: string) =>
    request<Conversation>('POST', '/terminal-sessions/import', { agentId, sessionId }),
  workspaces: () => request<Workspace[]>('GET', '/workspaces'),
  clearWorkspace: (id: string) => request<{ ok: true }>('DELETE', `/workspaces/${enc(id)}`),
  createDirectory: (path: string, name: string) => request<DirectoryListing>('POST', '/directories', { path, name }),
  directories: (path?: string) => request<DirectoryListing>('GET', `/directories${path ? `?path=${enc(path)}` : ''}`),
}
