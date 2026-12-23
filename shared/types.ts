// The contract between server/ and src/. Change it only in agreement with both sides.

export type AgentKind = 'claude' | 'codex' | 'generic'
export type PermissionMode = 'ask' | 'auto-edit' | 'auto' | 'plan' | 'full'

export interface PermissionModeOption {
  id: PermissionMode
  label: string
  /** What it really does for this agent, in plain words. */
  description: string
}

export interface Model {
  id: string
  label: string
  /** Thinking levels it accepts, lowest first. Empty: the level cannot be chosen. */
  efforts: { id: string; label: string; description?: string }[]
}

export interface Agent {
  id: string
  name: string
  kind: AgentKind
  command: string
  /** generic only. `{prompt}` and `{model}` are replaced; with no `{prompt}`, the prompt goes to stdin. */
  args: string[]
  env: Record<string, string>
  models: Model[]
  /** '' means: let the CLI use its own default. */
  defaultModel: string
  permissionModes: PermissionModeOption[]
  /** The command was found on this machine. */
  available: boolean
  /** Added by the user, so it can be edited and removed. */
  custom: boolean
  /** Terminal sessions of this agent can be listed and imported. */
  hasHistory: boolean
  /** The user took it off the lists to choose from. Its existing chats keep working. */
  hidden: boolean
}

export interface UsageWindow {
  /** e.g. '5-hour', 'Weekly', 'Monthly' */
  label: string
  /** 0 to 100, how much is used. */
  percent: number
  resetsAt: number | null
}
/** The plan limits of the account an agent is signed in to. */
export interface AgentUsage {
  /** Usually an email address; '' if unknown. */
  account: string
  plan: string
  windows: UsageWindow[]
  checkedAt: number
}
/** Running totals of a CLI session. `input` includes what came from the cache. */
export interface Tokens { input: number; output: number }

/** POST /api/agents and PUT /api/agents/:id. Always creates kind 'generic'. */
export interface AgentInput {
  name: string
  command: string
  args: string[]
  env?: Record<string, string>
  models?: string[]
}

/** An MCP server the user connected here. Claude and Codex get those that are on, in every chat. */
export interface McpInput {
  name: string
  /** Either `command` (with args and env) or `url` (with headers); the other is ''. */
  command: string
  args: string[]
  env: Record<string, string>
  url: string
  headers: Record<string, string>
  enabled: boolean
}
export interface McpServer extends McpInput { id: string }
/** How a server does for one agent: each account signs in for itself. */
export interface McpStatus {
  serverId: string
  status: 'connected' | 'sign-in' | 'failed'
  tools: string[]
  error: string
}

export interface TextPart { type: 'text'; id: string; text: string }
export interface ReasoningPart { type: 'reasoning'; id: string; text: string }
export interface ToolPart {
  type: 'tool'
  id: string
  name: string
  /** One-line summary, e.g. the shell command or file path. */
  title: string
  input: unknown
  output: string
  status: 'running' | 'done' | 'error'
}
export interface Question {
  question: string
  header?: string
  multiSelect?: boolean
  options: { label: string; description?: string }[]
}
export interface PermissionPart {
  type: 'permission'
  /** Also the requestId for the reply endpoint. */
  id: string
  toolName: string
  title: string
  input: unknown
  /** Present when the agent is asking the user something rather than asking for permission. */
  questions?: Question[]
  /** 'always' can be offered. */
  canAlways: boolean
  status: 'pending' | 'allowed' | 'denied' | 'expired'
}
export interface ErrorPart { type: 'error'; id: string; text: string }
/** Only in user messages. */
export interface ImagePart { type: 'image'; id: string; url: string }
/**
 * In user messages: a file that was sent along. In replies: one the agent made, in a chat without a folder.
 * `url` downloads the copy as it was then. With `picture`, `${url}?view=1` shows it.
 */
export interface FilePart { type: 'file'; id: string; name: string; size: number; url: string; picture?: true }
export type Part = ImagePart | FilePart | TextPart | ReasoningPart | ToolPart | PermissionPart | ErrorPart

export type MessageStatus = 'streaming' | 'done' | 'stopped' | 'error'
export interface Message {
  id: string
  role: 'user' | 'assistant'
  parts: Part[]
  createdAt: number
  status: MessageStatus
}

export interface ConversationSummary {
  id: string
  title: string
  agentId: string
  model: string
  /** Thinking level; '' means the CLI's own default. */
  effort: string
  permissionMode: PermissionMode
  cwd: string
  /** No folder was chosen: `cwd` is private to the chat, and what the agent makes there is attached to its replies. */
  workspace: boolean
  createdAt: number
  updatedAt: number
  running: boolean
  /** Running, but it needs an answer from the user to go on. */
  waiting: boolean
  /** The CLI's own session id; '' until the first turn starts, and always '' for generic agents. */
  sessionId: string
  /** Shell command that continues this chat in a terminal; '' if not possible. */
  resumeCommand: string
  /** null until the CLI has reported them. */
  tokens: Tokens | null
}
export interface Conversation extends ConversationSummary { messages: Message[] }

export interface TerminalSession {
  sessionId: string
  agentId: string
  title: string
  cwd: string
  updatedAt: number
  /** Set when it was already imported. */
  conversationId?: string
}

/** GET /api/conversations/:id/events. Each SSE `data:` is one of these. `snapshot` is always first. */
export type ServerEvent =
  | { type: 'snapshot'; conversation: Conversation }
  | { type: 'message.added'; message: Message }
  | { type: 'part.upsert'; messageId: string; part: Part }
  /** Append text to an existing text or reasoning part. */
  | { type: 'part.delta'; messageId: string; partId: string; text: string }
  | { type: 'message.status'; messageId: string; status: MessageStatus }
  | { type: 'conversation.updated'; summary: ConversationSummary }

/*
Every request and response body is JSON. Errors: non-2xx with { error: string } fit to show to the user.

GET    /api/agents                       Agent[]
POST   /api/agents                       AgentInput -> Agent
PUT    /api/agents/:id                   AgentInput -> Agent          (custom only)
DELETE /api/agents/:id                   -> { ok: true }              (custom only)
PUT    /api/agents/:id/hidden            { hidden: boolean } -> Agent
GET    /api/agents/:id/usage             AgentUsage (claude and codex only; ?refresh=1 skips the 60s cache)
GET    /api/agents/:id/mcp               McpStatus[]                  (claude and codex; starts the servers that are on, can take a while)
POST   /api/agents/:id/mcp/:serverId     {} -> { url } to sign in at; '' if already signed in
GET    /api/mcp                          McpServer[]
POST   /api/mcp                          McpInput -> McpServer
PUT    /api/mcp/:id                      McpInput -> McpServer
DELETE /api/mcp/:id                      -> { ok: true }
GET    /api/conversations                ConversationSummary[]        (newest updatedAt first)
POST   /api/conversations                CreateConversation -> Conversation
GET    /api/conversations/:id            Conversation
PATCH  /api/conversations/:id            { title?, model?, effort?, permissionMode?, cwd?, copyFiles? } -> ConversationSummary
                                         (cwd moves the chat to another folder, '' to a private one; 409 while running.
                                         copyFiles: also copy the files from the private folder, never over existing ones)
                                         (a new model that lacks the current effort resets it to '')
DELETE /api/conversations/:id            -> { ok: true }  (stops it; never touches the CLI's own files)
POST   /api/conversations/:id/messages   SendMessage -> 202 { ok: true }; 409 while running
POST   /api/conversations/:id/stop       -> { ok: true }
POST   /api/conversations/:id/permissions/:requestId   PermissionReply -> { ok: true }
GET    /api/conversations/:id/images/:name   the picture of an ImagePart
GET    /api/conversations/:id/files/:fileId  downloads the file of a FilePart; ?view=1 shows a picture
GET    /api/conversations/:id/events     SSE of ServerEvent
GET    /api/terminal-sessions?agentId=   TerminalSession[]            (newest first, at most 200)
POST   /api/terminal-sessions/import     { agentId, sessionId } -> Conversation (existing one if already imported)
GET    /api/workspaces                   Workspace[]                  (those with something in them, biggest first)
DELETE /api/workspaces/:id               -> { ok: true }  (the chat and the files sent in it stay); 409 while running
GET    /api/directories?path=            DirectoryListing             (no path = home)
POST   /api/directories                  { path, name } -> DirectoryListing of the new folder
*/
export interface ImageInput {
  mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'
  /** base64 */
  data: string
  /** What the file was called. */
  name?: string
}
export interface FileInput {
  name: string
  /** base64 */
  data: string
}
/** Text, images, files, or any mix. At most 10 images and 10 files; claude and codex only. */
export interface SendMessage { text: string; images?: ImageInput[]; files?: FileInput[] }

export interface CreateConversation {
  agentId: string
  /** Left out or '': the chat gets a private folder, and files are sent in the chat. */
  cwd?: string
  model?: string
  effort?: string
  permissionMode?: PermissionMode
}
export interface PermissionReply {
  decision: 'allow' | 'always' | 'deny'
  /** For questions: question text -> chosen label(s), comma separated, or free text. */
  answers?: Record<string, string>
}
/** The private working folder of a chat for which no folder was chosen. */
export interface Workspace {
  /** Also the id of its chat. */
  id: string
  /** Of the chat; null when that no longer exists. */
  title: string | null
  path: string
  /** Bytes. */
  size: number
  files: number
  running: boolean
}
export interface DirectoryListing { path: string; parent: string | null; directories: { name: string; path: string }[] }
