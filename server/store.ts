import { randomUUID } from 'node:crypto'
import { chmod, copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type { Conversation } from '../shared/types.ts'

/** What is kept on disk. `running` and `resumeCommand` are derived. */
export type StoredConversation = Omit<Conversation, 'running' | 'waiting' | 'resumeCommand'> & {
  /** The title is final: taken from the first message, imported, or set by the user. */
  titled: boolean
  /** The folder the CLI's session is still tied to: the chat moved, and the agent has not been told yet. */
  moved?: string
}

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const IMAGE_NAME = /^[0-9a-f-]{36}\.(png|jpg|gif|webp)$/
export const isConversationId = (id: string): boolean => ID.test(id)

const str = (v: unknown): v is string => typeof v === 'string'
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function isStored(v: any): v is StoredConversation {
  return !!v && typeof v === 'object' && [v.id, v.title, v.agentId, v.model, v.permissionMode, v.cwd, v.sessionId].every(str) &&
    num(v.createdAt) && num(v.updatedAt) && Array.isArray(v.messages) &&
    v.messages.every((m: any) => m && str(m.id) && (m.role === 'user' || m.role === 'assistant') &&
      Array.isArray(m.parts) && m.parts.every((p: any) => p && str(p.id) && str(p.type)))
}

type ListName = 'agents' | 'hidden-agents' | 'mcp-servers'

export class Store {
  readonly dir: string
  /** For Claude's --mcp-config. A file, because the servers' keys must not show up in a command line. */
  readonly mcpConfigFile: string
  private readonly conversationsDir: string
  private readonly imagesDir: string
  private readonly filesDir: string
  private readonly workspacesDir: string
  private readonly queues = new Map<string, Promise<void>>()

  constructor(dir = process.env.AGENT_UI_HOME || path.join(homedir(), '.agent-ui')) {
    this.dir = path.resolve(dir)
    this.conversationsDir = path.join(this.dir, 'conversations')
    this.mcpConfigFile = path.join(this.dir, 'mcp-claude.json')
    this.imagesDir = path.join(this.dir, 'images')
    this.filesDir = path.join(this.dir, 'files')
    this.workspacesDir = path.join(this.dir, 'workspaces')
  }

  async init(): Promise<void> {
    for (const dir of [this.dir, this.conversationsDir, this.imagesDir, this.filesDir, this.workspacesDir]) {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await chmod(dir, 0o700)
    }
  }

  async loadConversations(): Promise<StoredConversation[]> {
    const out: StoredConversation[] = []
    for (const name of await readdir(this.conversationsDir)) {
      if (!name.endsWith('.json') || !isConversationId(name.slice(0, -5))) continue
      try {
        const value: unknown = JSON.parse(await readFile(path.join(this.conversationsDir, name), 'utf8'))
        if (!isStored(value) || value.id !== name.slice(0, -5)) throw new Error('unexpected content')
        value.effort ??= '' // saved before thinking levels existed
        value.tokens ??= null
        value.workspace ??= false
        if (value.workspace) value.cwd = this.workspaceOf(value.id) // the data folder may have been moved
        out.push(value)
      } catch (error) {
        console.warn(`Skipping unreadable conversation ${name}: ${(error as Error).message}`)
      }
    }
    return out
  }

  /** `value` is read when the write begins, so queued saves always write the latest state. */
  saveConversation(id: string, value: () => StoredConversation | undefined): Promise<void> {
    const file = this.file(id)
    return this.enqueue(file, async () => {
      const current = value()
      if (current) await writeAtomic(file, JSON.stringify(current))
    })
  }

  deleteConversation(id: string): Promise<void> {
    const file = this.file(id)
    return this.enqueue(file, async () => {
      await rm(file, { force: true })
      for (const dir of [this.imagesDir, this.filesDir, this.workspacesDir]) await rm(path.join(dir, id), { recursive: true, force: true })
    })
  }

  /** Null for anything that is not a name given by saveImage. */
  imageFile(id: string, name: string): string | null {
    return isConversationId(id) && IMAGE_NAME.test(name) ? path.join(this.imagesDir, id, name) : null
  }

  async saveImage(id: string, extension: string, data: Buffer): Promise<{ name: string; path: string }> {
    const name = `${randomUUID()}.${extension}`
    const file = this.imageFile(id, name)
    if (!file) throw new Error('Invalid image')
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    await writeFile(file, data, { mode: 0o600 })
    return { name, path: file }
  }

  async deleteImage(file: string): Promise<void> {
    await rm(file, { force: true })
  }

  /** Where the pictures sent in a chat are. */
  imagesOf(id: string): string {
    if (!isConversationId(id)) throw new Error('Invalid conversation id')
    return path.join(this.imagesDir, id)
  }

  /** The working folder of a chat for which none was chosen. */
  workspaceOf(id: string): string {
    if (!isConversationId(id)) throw new Error('Invalid conversation id')
    return path.join(this.workspacesDir, id)
  }

  /** Everything counts here, also what is never sent, such as installed packages. */
  async listWorkspaces(): Promise<{ id: string; path: string; size: number; files: number }[]> {
    const out = []
    for (const id of (await readdir(this.workspacesDir)).filter(isConversationId)) {
      let size = 0
      let files = 0
      const folders = [this.workspaceOf(id)]
      for (const folder of folders) { // grows meanwhile
        for (const e of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
          const full = path.join(folder, e.name)
          if (e.isDirectory()) { folders.push(full); continue }
          files++
          size += (await lstat(full).catch(() => null))?.size ?? 0 // links are not followed
        }
      }
      out.push({ id, path: folders[0], size, files })
    }
    return out
  }

  /** Also true for a chat that has moved to another folder since. */
  async hasWorkspace(id: string): Promise<boolean> {
    return (await readdir(this.workspaceOf(id)).catch(() => [])).length > 0
  }

  async deleteWorkspace(id: string): Promise<void> {
    await rm(this.workspaceOf(id), { recursive: true, force: true })
  }

  async makeWorkspace(id: string): Promise<string> {
    const dir = this.workspaceOf(id)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    return dir
  }

  /** Where the files of a chat are. */
  filesOf(id: string): string {
    if (!isConversationId(id)) throw new Error('Invalid conversation id')
    return path.join(this.filesDir, id)
  }

  /** Each in a folder of its own, so that it can keep its name. `data` can also be the path of a file to copy. */
  async saveFile(id: string, name: string, data: Buffer | string): Promise<{ id: string; path: string }> {
    const fileId = randomUUID()
    const dir = path.join(this.filesOf(id), fileId)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const file = path.join(dir, name)
    if (typeof data === 'string') {
      await copyFile(data, file)
      await chmod(file, 0o600)
    } else await writeFile(file, data, { mode: 0o600 })
    return { id: fileId, path: file }
  }

  /** The state of the workspace after the last delivery. On disk, so that a crash loses no files. */
  async loadDelivered(id: string): Promise<Map<string, string> | null> {
    try {
      return new Map(JSON.parse(await readFile(path.join(this.filesOf(id), 'delivered.json'), 'utf8')) as [string, string][])
    } catch {
      return null
    }
  }

  async saveDelivered(id: string, files: Map<string, string>): Promise<void> {
    await mkdir(this.filesOf(id), { recursive: true, mode: 0o700 })
    await writeAtomic(path.join(this.filesOf(id), 'delivered.json'), JSON.stringify([...files]))
  }

  /** The chat whose workspace this folder is or was, or ''. */
  async workspaceOwner(dir: string): Promise<string> {
    const id = path.basename(dir)
    const parents = [this.workspacesDir, await realpath(this.workspacesDir).catch(() => '')]
    return isConversationId(id) && parents.includes(path.dirname(dir)) ? id : ''
  }

  async findFile(id: string, fileId: string): Promise<string | null> {
    if (!isConversationId(fileId)) return null
    const dir = path.join(this.filesOf(id), fileId)
    const [name] = await readdir(dir).catch(() => [])
    return name === undefined ? null : path.join(dir, name)
  }

  async deleteFile(id: string, fileId: string): Promise<void> {
    if (isConversationId(fileId)) await rm(path.join(this.filesOf(id), fileId), { recursive: true, force: true })
  }

  async loadList(name: ListName): Promise<unknown[]> {
    const file = path.join(this.dir, `${name}.json`)
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    try {
      const value: unknown = JSON.parse(text)
      if (Array.isArray(value)) return value
    } catch {}
    // Keep it: the next save would otherwise overwrite what the user had.
    const kept = `${file}.corrupt-${Date.now()}`
    await rename(file, kept)
    console.warn(`${name}.json could not be read. It was moved to ${kept}`)
    return []
  }

  saveList(name: ListName, list: unknown[]): Promise<void> {
    const file = path.join(this.dir, `${name}.json`)
    const text = JSON.stringify(list, null, 2)
    return this.enqueue(file, () => writeAtomic(file, text))
  }

  saveMcpConfig(value: unknown): Promise<void> {
    return this.enqueue(this.mcpConfigFile, () => writeAtomic(this.mcpConfigFile, JSON.stringify(value)))
  }

  private file(id: string): string {
    if (!isConversationId(id)) throw new Error('Invalid conversation id')
    return path.join(this.conversationsDir, `${id}.json`)
  }

  private enqueue(key: string, job: () => Promise<void>): Promise<void> {
    const run = (this.queues.get(key) ?? Promise.resolve()).catch(() => {}).then(job)
    this.queues.set(key, run)
    const clear = () => { if (this.queues.get(key) === run) this.queues.delete(key) }
    run.then(clear, clear)
    return run
  }
}

async function writeAtomic(file: string, text: string): Promise<void> {
  const tmp = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, text, { mode: 0o600 })
    await rename(tmp, file)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}
