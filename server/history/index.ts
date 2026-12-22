import type { Agent, Message, TerminalSession } from '../../shared/types.ts'
import { claudeFiles, claudeMeta, findClaudeFile, loadClaude } from './claude.ts'
import { codexMeta, codexSessions, codexTitles, loadCodex } from './codex.ts'
import { SESSION_ID, makeTitle, mapLimit } from './common.ts'
import type { SessionFile, SessionMeta } from './common.ts'

// Read-only: nothing here may write to the CLIs' own folders.

const MAX_SESSIONS = 200
const CONCURRENCY = 16

/** null: not a session worth listing. */
const cache = new Map<string, { mtime: number; size: number; meta: SessionMeta | null }>()

async function cachedMeta(file: SessionFile, read: (file: SessionFile) => Promise<SessionMeta | null>): Promise<SessionMeta | null> {
  const hit = cache.get(file.path)
  if (hit && hit.mtime === file.mtime && hit.size === file.size) return hit.meta
  let meta: SessionMeta | null
  try {
    meta = await read(file)
  } catch {
    return null // unreadable or just removed: leave it out, and try again next time
  }
  if (cache.size >= 5000) cache.clear()
  cache.set(file.path, { mtime: file.mtime, size: file.size, meta })
  return meta
}

/** Conversations started in the terminal, newest first. */
export async function listSessions(agent: Agent): Promise<TerminalSession[]> {
  if (agent.kind === 'generic') return []
  const codex = agent.kind === 'codex'
  const [files, titles] = await Promise.all([
    codex
      ? codexSessions(agent).then((found) => found.map(({ first, latest }) => ({ file: first, updatedAt: latest.mtime })))
      : claudeFiles(agent).then((found) => found.map((file) => ({ file, updatedAt: file.mtime }))),
    codex ? codexTitles(agent) : new Map<string, string>(),
  ])
  files.sort((a, b) => b.updatedAt - a.updatedAt)

  const sessions = new Map<string, TerminalSession>()
  for (let start = 0; start < files.length && sessions.size < MAX_SESSIONS; start += 50) {
    const batch = files.slice(start, start + 50)
    const metas = await mapLimit(batch, CONCURRENCY, ({ file }) => cachedMeta(file, codex ? codexMeta : claudeMeta))
    metas.forEach((meta, i) => {
      if (!meta || sessions.has(meta.sessionId)) return
      const title = makeTitle(titles.get(meta.sessionId) ?? '') || meta.title
      sessions.set(meta.sessionId, { sessionId: meta.sessionId, agentId: agent.id, title, cwd: meta.cwd, updatedAt: batch[i].updatedAt })
    })
  }
  return [...sessions.values()].slice(0, MAX_SESSIONS)
}

export async function loadSession(
  agent: Agent, sessionId: string,
): Promise<{ title: string; cwd: string; updatedAt: number; messages: Message[] } | null> {
  if (agent.kind === 'generic' || !SESSION_ID.test(sessionId)) return null
  if (agent.kind === 'claude') {
    const file = await findClaudeFile(agent, sessionId)
    return file && loadClaude(file)
  }
  return loadCodex(agent, sessionId)
}
