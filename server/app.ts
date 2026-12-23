import { mkdir, readdir, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import path from 'node:path'
import type { DirectoryListing } from '../shared/types.ts'
import { Agents } from './agents.ts'
import { isPicture } from './artifacts.ts'
import { Conversations, resolveDirectory } from './conversations.ts'
import { HttpError, guard, readJson, sendDownload, sendImage, sendJson, serveStatic } from './http.ts'
import { Mcp } from './mcp.ts'
import { Store } from './store.ts'
import { Usage } from './usage.ts'

const HEARTBEAT_MS = 15_000
/** About 50 MB of images and files, in base64. */
const MAX_MESSAGE = 70 * 1024 * 1024
const MAX_UNSENT = 32 * 1024 * 1024
const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"

export interface App {
  server: Server
  /** Stops all turns, saves, and closes connections. */
  close(): Promise<void>
}

export async function createApp(options: { distDir: string; home?: string }): Promise<App> {
  const store = new Store(options.home)
  await store.init()
  const agents = new Agents(store)
  await agents.init()
  const mcp = new Mcp(store)
  await mcp.init()
  const conversations = new Conversations(store, agents, mcp)
  await conversations.init()
  const usage = new Usage()
  const distDir = path.resolve(options.distDir)
  const ok = { ok: true }

  async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    let segments: string[]
    try { segments = url.pathname.slice('/api/'.length).split('/').map(decodeURIComponent) } catch { throw new HttpError(400, 'Bad address') }
    const [resource, id, action, extra] = segments
    const route = `${req.method} ${[resource, id && ':id', action, extra && ':id'].filter(Boolean).join('/')}`
    const json = (value: unknown, status = 200) => sendJson(res, status, value)
    if (segments.length > 4) throw new HttpError(404, 'Not found')

    if (resource === 'terminal-sessions') {
      if (req.method === 'GET' && segments.length === 1) return json(await conversations.terminalSessions(url.searchParams.get('agentId') ?? ''))
      if (req.method === 'POST' && id === 'import' && segments.length === 2) return json(await conversations.importSession(await readJson(req)))
      throw new HttpError(404, 'Not found')
    }
    switch (route) {
      case 'GET agents': return json(await agents.list())
      case 'POST agents': return json(await agents.create(await readJson(req)), 201)
      case 'PUT agents/:id': return json(await agents.update(id, await readJson(req)))
      case 'PUT agents/:id/hidden': return json(await agents.setHidden(id, (await readJson(req)).hidden))
      case 'GET agents/:id/usage': return json(await usage.get(await agents.get(id), url.searchParams.has('refresh')))
      case 'GET agents/:id/mcp': return json(await mcp.status(await agents.get(id)))
      case 'POST agents/:id/mcp/:id': return json(await mcp.signIn(await agents.get(id), extra))
      case 'GET mcp': return json(mcp.list())
      case 'POST mcp': return json(await mcp.create(await readJson(req)), 201)
      case 'PUT mcp/:id': return json(await mcp.update(id, await readJson(req)))
      case 'DELETE mcp/:id': await mcp.remove(id); return json(ok)
      case 'DELETE agents/:id': await agents.remove(id); return json(ok)
      case 'GET conversations': return json(conversations.list())
      case 'POST conversations': return json(await conversations.create(await readJson(req)), 201)
      case 'GET conversations/:id': return json(conversations.get(id))
      case 'PATCH conversations/:id': return json(await conversations.update(id, await readJson(req)))
      case 'DELETE conversations/:id': await conversations.remove(id); return json(ok)
      case 'POST conversations/:id/messages': await conversations.send(id, await readJson(req, MAX_MESSAGE)); return json(ok, 202)
      case 'POST conversations/:id/stop': conversations.stop(id); return json(ok)
      case 'POST conversations/:id/permissions/:id': conversations.reply(id, extra, await readJson(req)); return json(ok)
      case 'GET conversations/:id/images/:id': return sendImage(res, conversations.imageFile(id, extra))
      case 'GET conversations/:id/files/:id': {
        const file = await conversations.file(id, extra)
        return url.searchParams.has('view') && isPicture(file) ? sendImage(res, file) : sendDownload(res, file)
      }
      case 'GET conversations/:id/events': return events(req, res, id)
      case 'GET workspaces': return json(await conversations.workspaces())
      case 'DELETE workspaces/:id': await conversations.clearWorkspace(id); return json(ok)
      case 'GET directories': return json(await directories(url.searchParams.get('path')))
      case 'POST directories': return json(await createDirectory(await readJson(req)), 201)
      default: throw new HttpError(404, 'Not found')
    }
  }

  function events(req: IncomingMessage, res: ServerResponse, id: string): void {
    conversations.get(id) // 404 before the stream starts
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' })
    const unsubscribe = conversations.subscribe(id, (data) => {
      res.write(`data: ${data}\n\n`)
      // A stalled client: drop it, it gets a new snapshot when it reconnects.
      if (res.writableLength > MAX_UNSENT + data.length) res.destroy()
    })
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), HEARTBEAT_MS)
    res.on('error', () => {})
    res.on('close', () => {
      clearInterval(heartbeat)
      unsubscribe()
    })
  }

  const server = createServer((req, res) => {
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('x-frame-options', 'DENY')
    res.setHeader('referrer-policy', 'no-referrer')
    res.setHeader('content-security-policy', CSP)
    const handle = async () => {
      guard(req)
      // The raw path, not URL's normalised one, so that ".." is judged rather than silently resolved.
      const raw = (req.url ?? '/').split('?', 1)[0]
      if (!raw.startsWith('/')) throw new HttpError(400, 'Bad address')
      if (raw === '/api' || raw.startsWith('/api/')) await api(req, res, new URL(`http://localhost${req.url}`))
      else await serveStatic(req, res, distDir, raw)
    }
    handle().catch((error: unknown) => {
      if (res.headersSent) { res.destroy(); return }
      if (!(error instanceof HttpError)) console.error(error)
      sendJson(res, error instanceof HttpError ? error.status : 500, {
        error: error instanceof HttpError ? error.message : `Something went wrong: ${(error as Error)?.message ?? error}`,
      })
    })
  })

  return {
    server,
    async close() {
      mcp.close()
      await conversations.close()
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
    },
  }
}

async function createDirectory(input: Record<string, unknown>): Promise<DirectoryListing> {
  const parent = await resolveDirectory(input.path)
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name) throw new HttpError(400, 'Enter a name for the folder')
  if (name === '.' || name === '..' || /[/\\\0]/.test(name)) throw new HttpError(400, 'A folder name cannot contain / or \\')
  const dir = path.join(parent, name)
  try {
    await mkdir(dir)
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code === 'EEXIST') throw new HttpError(409, `There is already something called “${name}” here`)
    if (code === 'ENAMETOOLONG') throw new HttpError(400, 'This name is too long')
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') throw new HttpError(403, `You can't create folders in ${parent}`)
    throw error
  }
  return directories(dir)
}

async function directories(input: string | null): Promise<DirectoryListing> {
  const dir = await resolveDirectory(input || homedir())
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    throw new HttpError(403, `The folder ${dir} cannot be opened`)
  }
  const found = await Promise.all(entries.filter((e) => !e.name.startsWith('.')).map(async (e) => {
    const full = path.join(dir, e.name)
    const isDirectory = e.isDirectory() || (e.isSymbolicLink() && await stat(full).then((s) => s.isDirectory(), () => false))
    return isDirectory ? [{ name: e.name, path: full }] : []
  }))
  const parent = path.dirname(dir)
  return {
    path: dir,
    parent: parent === dir ? null : parent,
    directories: found.flat().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })),
  }
}
