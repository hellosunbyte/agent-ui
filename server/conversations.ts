import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, readdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import type {
  Agent, Conversation, ConversationSummary, Message, MessageStatus, Part, PermissionReply, ServerEvent, TerminalSession, Workspace,
} from '../shared/types.ts'
import { claude } from './adapters/claude.ts'
import { codex } from './adapters/codex.ts'
import { generic } from './adapters/generic.ts'
import type { Adapter, Turn, TurnImage, TurnSink } from './adapters/types.ts'
import { checkEffort, checkMode, checkModel } from './agents.ts'
import type { Agents } from './agents.ts'
import { MAX_FILES, WORKSPACE_INSTRUCTIONS, changedFiles, cleanName, copyInto, freeName, isPicture, makeZip, planDelivery, relatedFiles, snapshot, versionOf } from './artifacts.ts'
import type { Snapshot } from './artifacts.ts'
import { childEnv, expandHome, findCommand, shellQuote } from './env.ts'
import { HttpError } from './http.ts'
import type { Mcp } from './mcp.ts'
import { runProcess } from './process.ts'
import type { RunningProcess } from './process.ts'
import { isConversationId } from './store.ts'
import type { Store, StoredConversation } from './store.ts'

const ADAPTERS: Record<Agent['kind'], Adapter> = { claude, codex, generic }
const SAVE_EVERY_MS = 1000
const SESSION_ID = /^[A-Za-z0-9][\w-]{0,127}$/

interface RunningTurn {
  message: Message
  stopped: boolean
  turn?: Turn
  process?: RunningProcess
  done: Promise<void>
}

const IMAGE_TYPES: Record<string, { extension: string; matches(data: Buffer): boolean }> = {
  'image/png': { extension: 'png', matches: (d) => d.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) },
  'image/jpeg': { extension: 'jpg', matches: (d) => d.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) },
  'image/gif': { extension: 'gif', matches: (d) => d.subarray(0, 4).toString('latin1') === 'GIF8' },
  'image/webp': { extension: 'webp', matches: (d) => d.subarray(0, 4).toString('latin1') === 'RIFF' && d.subarray(8, 12).toString('latin1') === 'WEBP' },
}

function checkImages(agent: Agent, input: unknown): { name: string; extension: string; mediaType: string; data: Buffer }[] {
  if (input === undefined) return []
  if (!Array.isArray(input) || input.length > 10) throw new HttpError(400, 'At most 10 images can be sent at once')
  if (input.length && agent.kind === 'generic') throw new HttpError(400, `${agent.name} cannot receive images from here`)
  return input.map((image) => {
    const type = typeof image?.mediaType === 'string' && Object.hasOwn(IMAGE_TYPES, image.mediaType) ? IMAGE_TYPES[image.mediaType] : null
    const data = Buffer.from(typeof image?.data === 'string' ? image.data : '', 'base64')
    if (!type?.matches(data)) throw new HttpError(400, 'Only PNG, JPEG, GIF and WebP images can be sent')
    if (data.length > 5 * 1024 * 1024) throw new HttpError(400, 'Images can be at most 5 MB each')
    return { name: `${path.parse(cleanName(image.name ?? 'image')).name}.${type.extension}`, extension: type.extension, mediaType: image.mediaType, data }
  })
}

interface SentFile { id: string; name: string; path: string; size: number }

function checkFiles(agent: Agent, input: unknown): { name: string; data: Buffer }[] {
  if (input === undefined) return []
  if (!Array.isArray(input) || input.length > 10) throw new HttpError(400, 'At most 10 files can be sent at once')
  if (input.length && agent.kind === 'generic') throw new HttpError(400, `${agent.name} cannot receive files from here`)
  return input.map((file) => {
    const name = cleanName(file?.name)
    const data = Buffer.from(typeof file?.data === 'string' ? file.data : '', 'base64')
    if (!data.length) throw new HttpError(400, `${name} is empty`)
    if (data.length > 25 * 1024 * 1024) throw new HttpError(400, 'Files can be at most 25 MB each')
    return { name, data }
  })
}

/** Neither CLI takes files as such, but both can open them. Of a picture they get only the contents, and need the path to edit it. */
function withAttachments(prompt: string, files: string[], pictures: string[], workspace: boolean): string {
  const list = (paths: string[]) => paths.map((p) => `- ${p}`).join('\n')
  return [
    prompt.trim() && prompt,
    files.length && `The user attached ${files.length === 1 ? 'this file. Read it' : 'these files. Read them'}:\n${list(files)}`,
    pictures.length && `The attached ${pictures.length === 1 ? 'picture is' : 'pictures are'} also here, for when you need the file:\n${list(pictures)}`,
    !workspace && files.length + pictures.length > 0 && 'These are copies. Save changed versions in the current folder.',
  ].filter(Boolean).join('\n\n')
}

/** The CLIs keep the instructions a session began with, so the agent has to be told in the conversation. */
const movedNote = (c: StoredConversation): string => `(Note from Agent UI, not from the user: the user has moved this chat to another folder. Your current directory is now ${c.cwd}, and before it was ${c.moved}. ${c.workspace
  ? WORKSPACE_INSTRUCTIONS
  : 'It is the user\'s own folder. Save files there, and say what they are called: they are no longer attached to your replies. Earlier instructions about a private directory and attached files no longer apply.'})`

type Listener = (json: string) => void

export async function resolveDirectory(input: unknown): Promise<string> {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0')) throw new HttpError(400, 'Choose a folder')
  const dir = expandHome(input.trim())
  if (!path.isAbsolute(dir)) throw new HttpError(400, 'Use a full folder path, starting with / or ~')
  const info = await stat(dir).catch(() => null)
  if (!info?.isDirectory()) throw new HttpError(400, `The folder ${dir} does not exist`)
  return path.resolve(dir)
}

function titleFrom(text: string): string {
  const chars = [...text.replace(/\s+/g, ' ').trim()]
  return chars.length > 60 ? `${chars.slice(0, 59).join('').trimEnd()}…` : chars.join('')
}

export class Conversations {
  private readonly store: Store
  private readonly agents: Agents
  private readonly mcp: Mcp
  private readonly all = new Map<string, StoredConversation>()
  private readonly turns = new Map<string, RunningTurn>()
  /** Chats with a message that is being prepared. */
  private readonly sending = new Set<string>()
  private readonly listeners = new Map<string, Set<Listener>>()
  private readonly saveTimers = new Map<string, NodeJS.Timeout>()
  private closing = false

  constructor(store: Store, agents: Agents, mcp: Mcp) {
    this.mcp = mcp
    this.store = store
    this.agents = agents
  }

  async init(): Promise<void> {
    for (const c of await this.store.loadConversations()) {
      let changed = false
      for (const m of c.messages) {
        if (m.status !== 'streaming') continue
        m.status = 'stopped'
        changed = true
        m.parts = m.parts.map((p) => settledPart(p, 'stopped'))
      }
      this.all.set(c.id, c)
      if (changed) this.save(c.id)
    }
  }

  // --- reading

  list(): ConversationSummary[] {
    return [...this.all.values()].map((c) => this.summary(c)).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  get(id: string): Conversation {
    const c = this.require(id)
    return { ...this.summary(c), messages: c.messages }
  }

  private require(id: string): StoredConversation {
    const c = this.all.get(id)
    if (!c) throw new HttpError(404, 'This chat no longer exists')
    return c
  }

  private summary(c: StoredConversation): ConversationSummary {
    const { messages: _messages, titled: _titled, moved: _moved, ...rest } = c
    return { ...rest, running: this.turns.has(c.id), waiting: this.waiting(c.id), resumeCommand: this.resumeCommand(c) }
  }

  private waiting(id: string): boolean {
    return this.turns.get(id)?.message.parts.some((p) => p.type === 'permission' && p.status === 'pending') ?? false
  }

  private resumeCommand(c: StoredConversation): string {
    const agent = this.agents.peek(c.agentId)
    if (!agent || !SESSION_ID.test(c.sessionId)) return ''
    const cd = `cd ${shellQuote(c.moved ?? c.cwd)} && `
    if (agent.kind === 'codex') return `${cd}codex resume ${c.sessionId}`
    if (agent.kind !== 'claude') return ''
    const profile = agent.env.CLAUDE_CONFIG_DIR
    return `${cd}${profile ? `CLAUDE_CONFIG_DIR=${shellQuote(profile)} ` : ''}claude --resume ${c.sessionId}`
  }

  /** The snapshot is sent and the listener added in one go, so no event can fall in between. */
  subscribe(id: string, listener: Listener): () => void {
    listener(JSON.stringify({ type: 'snapshot', conversation: this.get(id) } satisfies ServerEvent))
    let set = this.listeners.get(id)
    if (!set) this.listeners.set(id, (set = new Set()))
    set.add(listener)
    return () => {
      set.delete(listener)
      if (!set.size && this.listeners.get(id) === set) this.listeners.delete(id)
    }
  }

  private publish(id: string, event: ServerEvent): void {
    const set = this.listeners.get(id)
    if (!set?.size) return
    const json = JSON.stringify(event)
    for (const listener of [...set]) listener(json)
  }

  private publishSummary(c: StoredConversation): void {
    this.publish(c.id, { type: 'conversation.updated', summary: this.summary(c) })
  }

  // --- changing

  async create(input: Record<string, unknown>): Promise<Conversation> {
    const agent = await this.agents.get(input.agentId)
    const id = randomUUID()
    const workspace = input.cwd === undefined || input.cwd === ''
    const model = checkModel(agent, input.model)
    const effort = checkEffort(agent, model, input.effort)
    // There is nothing of the user's in a new workspace, so by default the agent need not ask for each file there.
    const mode = input.permissionMode ?? (workspace ? agent.permissionModes.find((m) => m.id === 'auto-edit')?.id : undefined)
    const permissionMode = checkMode(agent, mode)
    const cwd = workspace ? await this.store.makeWorkspace(id) : await resolveDirectory(input.cwd)
    return this.add({
      id, workspace,
      title: 'New chat', titled: false, agentId: agent.id, cwd, sessionId: '', updatedAt: Date.now(), messages: [], tokens: null,
      model, effort, permissionMode,
    })
  }

  private async add(fields: Omit<StoredConversation, 'createdAt'>): Promise<Conversation> {
    const c: StoredConversation = { createdAt: Date.now(), ...fields }
    this.all.set(c.id, c)
    await this.flush(c.id)
    return this.get(c.id)
  }

  async update(id: string, input: Record<string, unknown>): Promise<ConversationSummary> {
    const c = this.require(id)
    const next: Partial<StoredConversation> = {}
    if (input.title !== undefined) {
      if (typeof input.title !== 'string' || !input.title.trim()) throw new HttpError(400, 'Enter a title')
      next.title = input.title.trim().slice(0, 200)
      next.titled = true
    }
    if (input.model !== undefined || input.effort !== undefined || input.permissionMode !== undefined) {
      const agent = await this.agents.get(c.agentId)
      const model = input.model === undefined ? c.model : (next.model = checkModel(agent, input.model))
      if (input.effort !== undefined) next.effort = checkEffort(agent, model, input.effort)
      else if (!agent.models.find((m) => m.id === model)?.efforts.some((e) => e.id === c.effort)) next.effort = ''
      if (input.permissionMode !== undefined) next.permissionMode = checkMode(agent, input.permissionMode)
    }
    if (input.cwd !== undefined) await this.move(c, input.cwd, input.copyFiles === true)
    Object.assign(c, next)
    await this.flush(id)
    this.publishSummary(c)
    return this.summary(c)
  }

  /** To a folder of the user, or with '' to a private one. The old folder stays as it is. */
  private async move(c: StoredConversation, input: unknown, copyFiles: boolean): Promise<void> {
    if (this.turns.has(c.id) || this.sending.has(c.id)) throw new HttpError(409, 'Wait for the current reply to finish, or stop it')
    this.sending.add(c.id) // no message may start meanwhile
    try {
      const workspace = input === ''
      const cwd = workspace ? await this.store.makeWorkspace(c.id) : await resolveDirectory(input)
      if (cwd === c.cwd) return
      if (copyFiles && c.workspace) await copyInto(c.cwd, [...(await snapshot(c.cwd)).keys()], cwd)
      if (c.messages.length) c.moved ??= c.cwd
      if (c.moved === cwd) delete c.moved // back before anything was sent
      c.cwd = cwd
      c.workspace = workspace
    } finally {
      this.sending.delete(c.id)
    }
  }

  async remove(id: string): Promise<void> {
    this.require(id)
    const running = this.turns.get(id)
    this.stop(id)
    this.all.delete(id) // from here on nothing saves it again
    clearTimeout(this.saveTimers.get(id))
    this.saveTimers.delete(id)
    await running?.done // until then it may write files
    await this.store.deleteConversation(id)
  }

  async workspaces(): Promise<Workspace[]> {
    return (await this.store.listWorkspaces())
      .map((w) => ({ ...w, title: this.all.get(w.id)?.title ?? null, running: this.turns.has(w.id) || this.sending.has(w.id) }))
      .filter((w) => w.files > 0 || w.title === null)
      .sort((a, b) => b.size - a.size)
  }

  /** Only what the agent worked with: the chat keeps its messages and the files sent in it. */
  async clearWorkspace(id: string): Promise<void> {
    if (!isConversationId(id)) throw new HttpError(404, 'This folder no longer exists')
    if (this.turns.has(id) || this.sending.has(id)) throw new HttpError(409, 'The agent is still working in this folder. Stop it first, or wait')
    this.sending.add(id) // no message may start meanwhile
    try {
      await this.store.deleteWorkspace(id)
      if (this.all.get(id)?.workspace) await this.store.makeWorkspace(id) // empty, so that the command for the terminal still works
    } finally {
      this.sending.delete(id)
    }
  }

  async send(id: string, input: Record<string, unknown>): Promise<void> {
    const c = this.require(id)
    if (this.turns.has(id) || this.sending.has(id)) throw new HttpError(409, 'Wait for the current reply to finish, or stop it')
    this.sending.add(id) // two messages at once would get in each other's way in the workspace
    try {
      await this.prepare(c, input)
    } finally {
      this.sending.delete(id)
    }
  }

  private async prepare(c: StoredConversation, input: Record<string, unknown>): Promise<void> {
    const { id } = c
    const text = typeof input.text === 'string' ? input.text.replaceAll('\0', '') : ''
    const some = (v: unknown) => Array.isArray(v) && v.length > 0
    if (!text.trim() && !some(input.images) && !some(input.files)) throw new HttpError(400, 'Write a message first')
    const agent = await this.agents.get(c.agentId)
    const cwd = c.workspace ? await this.store.makeWorkspace(id) : await resolveDirectory(c.cwd)
    const env = childEnv(agent.env)
    const command = findCommand(agent.command, env)
    if (!command) throw new HttpError(400, `"${agent.command}" was not found on this computer`)
    const images: (TurnImage & { url: string })[] = []
    const files: SentFile[] = []
    const placed: string[] = [] // in the workspace
    let before: Snapshot | null = null
    let request = ''
    let sessionFile = ''
    try {
      const newFiles = checkFiles(agent, input.files)
      const newImages = checkImages(agent, input.images)
      for (const { extension, mediaType, data } of newImages) {
        const { name, path: file } = await this.store.saveImage(id, extension, data)
        images.push({ path: file, mediaType, base64: data.toString('base64'), url: `/api/conversations/${id}/images/${name}` })
      }
      for (const { name, data } of newFiles) files.push({ ...await this.store.saveFile(id, name, data), name, size: data.length })
      if (c.workspace) {
        // The agent gets copies it can change; the chat keeps showing what was sent.
        for (const { name, path: from } of [...files, ...images.map((image, n) => ({ name: newImages[n].name, path: image.path }))]) {
          const to = path.join(cwd, freeName(name, await readdir(cwd)))
          await copyFile(from, to, constants.COPYFILE_EXCL)
          placed.push(to)
        }
        before = await this.store.loadDelivered(id) ?? await snapshot(cwd)
        for (const file of placed) before.set(path.basename(file), await versionOf(file) ?? '')
        await this.store.saveDelivered(id, before)
        request = withAttachments(text, placed.slice(0, files.length), placed.slice(files.length), true)
      } else request = withAttachments(text, files.map((f) => f.path), images.map((i) => i.path), false)
      if (c.moved) {
        request = [request, movedNote(c)].filter(Boolean).join('\n\n')
        if (agent.kind === 'claude' && c.sessionId) {
          const { findClaudeFile } = await import('./history/claude.ts')
          sessionFile = (await findClaudeFile(agent, c.sessionId))?.path ?? ''
        }
      }
      if (!this.all.has(id)) throw new HttpError(404, 'This chat no longer exists')
      if (this.closing) throw new HttpError(503, 'Agent UI is shutting down')
    } catch (error) {
      await Promise.all([...placed.map((f) => rm(f, { force: true })), ...images.map((i) => this.store.deleteImage(i.path)), ...files.map((f) => this.store.deleteFile(id, f.id))])
      if (!this.all.has(id)) await this.store.deleteConversation(id) // deleted meanwhile: leave nothing behind
      throw error
    }
    this.start(c, agent, { command, cwd, env }, text, request, sessionFile, images, files, before)
  }

  imageFile(id: string, name: string): string {
    this.require(id)
    const file = this.store.imageFile(id, name)
    if (!file) throw new HttpError(404, 'This image no longer exists')
    return file
  }

  async file(id: string, fileId: string): Promise<string> {
    this.require(id)
    const file = await this.store.findFile(id, fileId)
    if (!file) throw new HttpError(404, 'This file no longer exists')
    return file
  }

  stop(id: string): void {
    this.require(id)
    const running = this.turns.get(id)
    if (!running || running.stopped) return
    running.stopped = true
    running.process?.stop()
  }

  reply(id: string, requestId: string, input: Record<string, unknown>): void {
    const c = this.require(id)
    const running = this.turns.get(id)
    const messages = running ? [running.message] : c.messages
    const part = messages.flatMap((m) => m.parts).find((p) => p.type === 'permission' && p.id === requestId)
    if (part?.type !== 'permission') throw new HttpError(404, 'This request no longer exists')
    if (part.status !== 'pending' || !running || running.stopped) throw new HttpError(409, 'This request was already answered or has expired')
    const { decision, answers } = input
    if (decision !== 'allow' && decision !== 'always' && decision !== 'deny') throw new HttpError(400, 'Choose allow, always or deny')
    if (decision === 'always' && !part.canAlways) throw new HttpError(400, 'This request can only be allowed once')
    if (part.questions && decision !== 'deny') {
      if (!answers || typeof answers !== 'object' || Array.isArray(answers) || !Object.keys(answers).length ||
        !Object.values(answers).every((a) => typeof a === 'string')) throw new HttpError(400, 'Answer the question first')
    }
    const sent = running.turn?.reply?.(part, { decision, answers } as PermissionReply) ?? false
    this.upsert(c, running.message, { ...part, status: !sent ? 'expired' : decision === 'deny' ? 'denied' : 'allowed' })
    if (!sent) throw new HttpError(409, 'The agent is no longer waiting for this answer')
  }

  // --- terminal sessions

  async terminalSessions(agentId: string): Promise<TerminalSession[]> {
    const agent = await this.agents.get(agentId)
    if (!agent.hasHistory) return []
    const history = await import('./history/index.ts')
    const sessions = await history.listSessions(agent)
    return sessions.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 200).map((s) => {
      const existing = this.bySession(agent.id, s.sessionId)
      return existing ? { ...s, conversationId: existing.id } : s
    })
  }

  private bySession(agentId: string, sessionId: string): StoredConversation | undefined {
    return [...this.all.values()].find((c) => c.agentId === agentId && c.sessionId === sessionId)
  }

  async importSession(input: Record<string, unknown>): Promise<Conversation> {
    const agent = await this.agents.get(input.agentId)
    const { sessionId } = input
    if (!agent.hasHistory || typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) throw new HttpError(400, 'Choose a session')
    const history = await import('./history/index.ts')
    const loaded = await history.loadSession(agent, sessionId)
    const owner = loaded ? await this.store.workspaceOwner(loaded.cwd) : ''
    const existing = this.bySession(agent.id, sessionId) // checked after loading: a double click must not import twice
    if (existing) {
      if (loaded) await this.catchUp(existing, loaded)
      return this.get(existing.id)
    }
    if (!loaded) throw new HttpError(404, 'This session was not found')
    // From a chat without a folder that was deleted: the CLI only finds the session from the same folder, so take the same id.
    const id = owner && !this.all.has(owner) ? owner : randomUUID()
    const mode = owner ? agent.permissionModes.find((m) => m.id === 'auto-edit')?.id : undefined
    return this.add({
      id, workspace: owner !== '',
      title: titleFrom(loaded.title) || 'Terminal session', titled: true, agentId: agent.id, cwd: owner ? this.store.workspaceOf(id) : loaded.cwd, sessionId,
      updatedAt: loaded.updatedAt, messages: loaded.messages, tokens: null, model: agent.defaultModel, effort: '', permissionMode: checkMode(agent, mode),
    })
  }

  /** The chat went on in the terminal since: show those messages too. */
  private async catchUp(c: StoredConversation, loaded: { updatedAt: number; messages: Message[] }): Promise<void> {
    const prompts = (messages: Message[]) => messages.filter((m) => m.role === 'user').length
    if (this.turns.has(c.id) || this.sending.has(c.id) || prompts(loaded.messages) <= prompts(c.messages)) return
    if (c.messages.some((m) => m.role === 'assistant' && m.parts.some((p) => p.type === 'file'))) {
      // The transcript knows nothing of the files attached to the replies, so keep those and add only what is new.
      const next = loaded.messages.findIndex((m) => m.role === 'user' && m.createdAt > c.updatedAt)
      if (next < 0) return
      c.messages = [...c.messages, ...loaded.messages.slice(next)]
    } else c.messages = loaded.messages
    c.updatedAt = loaded.updatedAt
    await this.flush(c.id)
    this.publish(c.id, { type: 'snapshot', conversation: this.get(c.id) })
  }

  // --- running a turn

  private start(c: StoredConversation, agent: Agent, target: { command: string; cwd: string; env: Record<string, string> }, text: string, request: string, sessionFile: string, images: (TurnImage & { url: string })[], files: SentFile[], before: Snapshot | null): void {
    const history = c.messages.slice()
    const now = Date.now()
    const user: Message = { id: randomUUID(), role: 'user', parts: [
      ...images.map((i, n): Part => ({ type: 'image', id: `image-${n}`, url: i.url })),
      ...files.map((f): Part => ({ type: 'file', id: f.id, name: f.name, size: f.size, url: `/api/conversations/${c.id}/files/${f.id}` })),
      ...(text.trim() ? [{ type: 'text' as const, id: 'text', text }] : []),
    ], createdAt: now, status: 'done' }
    const message: Message = { id: randomUUID(), role: 'assistant', parts: [], createdAt: now, status: 'streaming' }
    c.messages.push(user, message)
    c.updatedAt = now
    if (!c.titled) {
      c.title = titleFrom(text || files[0]?.name || '') || 'Image'
      c.titled = true
    }

    const running: RunningTurn = { message, stopped: false, done: Promise.resolve() }
    this.turns.set(c.id, running)
    this.publish(c.id, { type: 'message.added', message: user })
    this.publish(c.id, { type: 'message.added', message })
    this.publishSummary(c)
    void this.flush(c.id)
    running.done = this.run(c, agent, target, request, sessionFile, images, history, running)
      .catch((error: Error) => {
        console.error(error)
        return error.message
      })
      .then(async (failure) => {
        if (before) await this.deliver(c, message, before)
        await this.finish(c, running, failure)
      })
  }

  /** Resolves with '' when all went well, otherwise with the error; the caller shows it if it isn't shown yet. */
  private async run(
    c: StoredConversation, agent: Agent, target: { command: string; cwd: string; env: Record<string, string> },
    prompt: string, sessionFile: string, images: TurnImage[], history: Message[], running: RunningTurn,
  ): Promise<string> {
    const { message } = running
    let failure = ''
    const sink: TurnSink = {
      session: (id) => {
        delete c.moved // the agent has the message that tells it
        if ((id && !SESSION_ID.test(id)) || c.sessionId === id) return
        c.sessionId = id
        this.save(c.id)
        this.publishSummary(c)
      },
      tokens: (total) => { c.tokens = total }, // published and saved when the turn ends
      upsert: (part) => this.upsert(c, message, part),
      delta: (type, partId, text) => {
        const part = message.parts.find((p) => p.id === partId)
        if (!part) return this.upsert(c, message, { type, id: partId, text })
        if (!text || part.type !== type) return
        part.text += text
        this.publish(c.id, { type: 'part.delta', messageId: message.id, partId, text })
        this.save(c.id)
      },
      get: (partId) => message.parts.find((p) => p.id === partId),
      fail: (text) => { failure ||= text },
      send: (value) => running.process?.write(`${JSON.stringify(value)}\n`) ?? false,
      endInput: () => running.process?.endInput(),
    }

    const mcp = this.mcp.launch(agent)
    const sent = (type: Part['type']) => c.messages.some((m) => m.parts.some((p) => p.type === type))
    const readDirs = c.workspace ? [] : [...(sent('file') ? [this.store.filesOf(c.id)] : []), ...(sent('image') ? [this.store.imagesOf(c.id)] : []), ...(await this.store.hasWorkspace(c.id) ? [this.store.workspaceOf(c.id)] : [])]
    let turn: Turn
    try {
      turn = ADAPTERS[agent.kind]({ agent, model: c.model, effort: c.effort, permissionMode: c.permissionMode, sessionId: c.sessionId, sessionFile, prompt, images, history, readDirs, instructions: c.workspace ? WORKSPACE_INSTRUCTIONS : '', mcpArgs: mcp.args }, sink)
    } catch (error) {
      return (error as Error).message
    }
    running.turn = turn
    if (agent.kind === 'generic') delete c.moved // has no session
    const child = runProcess({ ...target, env: { ...target.env, ...mcp.env }, args: turn.args, onStdout: turn.onStdout })
    running.process = child
    if (turn.stdin) child.write(turn.stdin)
    if (!turn.interactive) child.endInput()

    const result = await child.done
    if (result.spawnError) return `${agent.name} could not be started: ${result.spawnError}`
    turn.onEnd(result.stderr)
    if (failure) return failure
    const details = result.stderr.split('\n').slice(-15).join('\n').slice(-2000)
    if (result.code !== 0) {
      const how = result.signal ? `was ended by ${result.signal}` : `exited with code ${result.code}`
      return `${agent.name} ${how}.${details ? `\n\n${details}` : ''}`
    }
    return message.parts.length ? '' : `${agent.name} ended without a reply.${details ? `\n\n${details}` : ''}`
  }

  /** Attaches what the turn added or changed in the workspace to the reply, as copies: a later turn may change it again. */
  private async deliver(c: StoredConversation, message: Message, before: Snapshot): Promise<void> {
    if (!this.all.has(c.id)) return // deleted meanwhile
    const attach = async (name: string, data: Buffer | string) => {
      const saved = await this.store.saveFile(c.id, name, data)
      const { size } = await stat(saved.path)
      this.upsert(c, message, {
        type: 'file', id: saved.id, name, size, url: `/api/conversations/${c.id}/files/${saved.id}`, ...(isPicture(name) && { picture: true as const }),
      })
    }
    const problems: string[] = []
    const attempt = async (what: string, job: () => Promise<void>) => {
      try { await job() } catch (error) { problems.push(`${what}: ${(error as Error).message}`) }
    }
    const now = await snapshot(c.cwd)
    const changed = changedFiles(before, now)
    const { files, zip } = planDelivery(before, now)
    for (const file of files) await attempt(file, () => attach(path.posix.basename(file), path.join(c.cwd, file)))
    if (zip) {
      const name = cleanName(`${zip.folder || c.title.replace(/[/\\:]/g, ' ').replace(/[.…]+$/, '')}.zip`)
      await attempt(name, async () => {
        const all = zip.folder ? zip.files : await relatedFiles(c.cwd, zip.files, changed)
        const fresh = all.filter((f) => changed.includes(f))
        let data: Buffer
        try {
          data = await makeZip(c.cwd, all)
        } catch (error) {
          if (fresh.length === all.length) throw error
          data = await makeZip(c.cwd, fresh)
          problems.push(`${name} has only the files changed in this reply. ${(error as Error).message}`)
        }
        await attach(name, data)
      })
    }
    if (now.size >= MAX_FILES && before.size < MAX_FILES) problems.push(`There are more than ${MAX_FILES} files, so some were not looked at. All are in ${c.cwd}`)
    if (problems.length) this.upsert(c, message, { type: 'error', id: 'delivery', text: `Not every file could be sent here.\n${problems.join('\n')}` })
    await this.store.saveDelivered(c.id, now).catch((error: Error) => console.error(`Could not save what was sent: ${error.message}`))
  }

  private async finish(c: StoredConversation, running: RunningTurn, failure: string): Promise<void> {
    const { message } = running
    const status: MessageStatus = running.stopped ? 'stopped' : failure ? 'error' : 'done'
    for (const part of [...message.parts]) {
      const settled = settledPart(part, status)
      if (settled !== part) this.upsert(c, message, settled)
    }
    if (status === 'error' && !message.parts.some((p) => p.type === 'error' && p.text === failure)) {
      this.upsert(c, message, { type: 'error', id: 'error', text: failure })
    }
    message.status = status
    c.updatedAt = Date.now()
    this.turns.delete(c.id)
    this.publish(c.id, { type: 'message.status', messageId: message.id, status })
    this.publishSummary(c)
    await this.flush(c.id)
  }

  private upsert(c: StoredConversation, message: Message, part: Part): void {
    const index = message.parts.findIndex((p) => p.id === part.id)
    if (index < 0) message.parts.push(part)
    else message.parts[index] = part
    this.publish(c.id, { type: 'part.upsert', messageId: message.id, part })
    if (part.type === 'permission') this.publishSummary(c)
    this.save(c.id)
  }

  // --- saving

  private save(id: string): void {
    if (this.saveTimers.has(id) || !this.all.has(id)) return
    this.saveTimers.set(id, setTimeout(() => void this.flush(id), SAVE_EVERY_MS))
  }

  private async flush(id: string): Promise<void> {
    clearTimeout(this.saveTimers.get(id))
    this.saveTimers.delete(id)
    try {
      await this.store.saveConversation(id, () => this.all.get(id))
    } catch (error) {
      console.error(`Could not save a conversation: ${(error as Error).message}`)
    }
  }

  async close(): Promise<void> {
    this.closing = true
    const running = [...this.turns]
    for (const [id] of running) if (this.all.has(id)) this.stop(id)
    await Promise.all(running.map(([, turn]) => turn.done))
    await Promise.all([...this.saveTimers.keys()].map((id) => this.flush(id)))
  }
}

/** Nothing stays "running" or "pending" once the turn is over. */
function settledPart(part: Part, status: MessageStatus): Part {
  if (part.type === 'permission' && part.status === 'pending') return { ...part, status: 'expired' }
  if (part.type === 'tool' && part.status === 'running') return { ...part, status: status === 'done' ? 'done' : 'error' }
  return part
}
