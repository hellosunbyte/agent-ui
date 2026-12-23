import type { Agent, Message, Part, PermissionMode, PermissionPart, PermissionReply, Tokens } from '../../shared/types.ts'

export interface TurnImage { path: string; mediaType: string; base64: string }

export interface TurnInput {
  agent: Agent
  model: string
  /** '' leaves it to the CLI. */
  effort: string
  permissionMode: PermissionMode
  /** '' starts a new session. */
  sessionId: string
  /** The file of a session from another folder, to be continued here as a copy; '' for none. Claude only: Codex finds its sessions from anywhere. */
  sessionFile: string
  /** May be '' when there are images. */
  prompt: string
  images: TurnImage[]
  /** Folders outside the working folder with what the user sent in this chat. */
  readDirs: string[]
  /** From Agent UI, not from the user; '' for none. */
  instructions: string
  /** Options that give the CLI the user's MCP servers. */
  mcpArgs: string[]
  /** Messages before this prompt. */
  history: Message[]
}

/** How an adapter reports what the CLI did. Part ids are unique within the turn's message. */
export interface TurnSink {
  session(id: string): void
  /** Totals of the whole session so far, not of this turn. */
  tokens(total: Tokens): void
  upsert(part: Part): void
  delta(type: 'text' | 'reasoning', partId: string, text: string): void
  get(partId: string): Part | undefined
  /** Shows the error (once per text) and makes the turn end as failed. */
  fail(text: string): void
  /** Sends one line to the CLI; false when it no longer listens. */
  send(message: unknown): boolean
  endInput(): void
}

export interface Turn {
  args: string[]
  /** Written to stdin right after the start. */
  stdin: string
  /** Leave stdin open after `stdin`; the adapter calls endInput() itself. */
  interactive?: boolean
  /** Decoded text, in chunks of any size. */
  onStdout(text: string): void
  /** Output is complete; `stderr` is its tail. */
  onEnd(stderr: string): void
  reply?(part: PermissionPart, reply: PermissionReply): boolean
}

/** Throws an Error fit to show to the user when the turn cannot be started. */
export type Adapter = (input: TurnInput, sink: TurnSink) => Turn
