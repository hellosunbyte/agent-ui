import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Agent, AgentUsage, Conversation, ConversationSummary, Message, Part, ServerEvent } from '../shared/types.ts'
import { createApp } from '../server/app.ts'
import type { App } from '../server/app.ts'
import { freeName, planDelivery, relatedFiles, snapshot } from '../server/artifacts.ts'

// Everything lives in a temporary home, so no real profile, chat or CLI is involved.
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'agent-ui-test-')))
const home = path.join(root, 'home')
const data = path.join(root, 'data')
const bin = path.join(root, 'bin')
const dist = path.join(root, 'dist')
const work = path.join(root, "it's work")
const log = path.join(root, 'log.jsonl')
const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url))
const OLD = '11111111-2222-4333-8444-555555555555'

let app: App
let port = 0

before(async () => {
  for (const dir of [home, data, bin, work, path.join(dist, 'assets'), path.join(data, 'conversations'), path.join(home, '.codex'),
    ...['.claude', '.claude-A', '.claudeA', '.claude-empty'].map((d) => path.join(home, d))]) mkdirSync(dir, { recursive: true })
  for (const d of ['.claude-A', '.claudeA']) writeFileSync(path.join(home, d, '.claude.json'), '{}')
  writeFileSync(path.join(home, '.codex/config.toml'), 'model = "not-allowed"\n[profiles.x]\nmodel = "hidden"\n')
  writeFileSync(path.join(home, '.codex/models_cache.json'), JSON.stringify({ models: [
    { slug: 'hidden', visibility: 'hide' }, { slug: 'good', display_name: 'Good', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'ultra', description: 'Most' }] }, { slug: 'other', visibility: 'list' }] }))
  for (const name of ['claude', 'codex']) symlinkSync(path.join(fixtures, `fake-${name}.mjs`), path.join(bin, name))
  writeFileSync(path.join(dist, 'index.html'), '<title>app</title>')
  writeFileSync(path.join(dist, 'assets/a.js'), 'let a')
  writeFileSync(path.join(root, 'secret.txt'), 'secret')
  const old: Omit<Conversation, 'effort' | 'tokens' | 'workspace'> & { titled: boolean } = {
    id: OLD, title: 'Old', titled: true, agentId: 'claude-default', model: '', permissionMode: 'ask', cwd: work, createdAt: 1, updatedAt: 1,
    running: true, waiting: false, resumeCommand: '', sessionId: '',
    messages: [{ id: 'm', role: 'assistant', createdAt: 1, status: 'streaming', parts: [
      { type: 'text', id: 'a', text: 'partial' },
      { type: 'permission', id: 'b', toolName: 'Bash', title: 'x', input: {}, canAlways: false, status: 'pending' },
      { type: 'tool', id: 'c', name: 'Bash', title: 'x', input: {}, output: '', status: 'running' }] }],
  }
  writeFileSync(path.join(data, 'conversations', `${OLD}.json`), JSON.stringify(old))
  writeFileSync(path.join(data, 'conversations', `${OLD.replace('1', '2')}.json`), '{"id": tru')
  Object.assign(process.env, {
    HOME: home, AGENT_UI_HOME: data, FAKE_LOG: log, PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    CLAUDECODE: '1', CLAUDE_CONFIG_DIR: '/wrong', CLAUDE_CODE_ENTRYPOINT: 'cli', AI_AGENT: 'x',
  })
  app = await createApp({ distDir: dist })
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve))
  port = (app.server.address() as AddressInfo).port
})

after(async () => {
  await app?.close()
  rmSync(root, { recursive: true, force: true })
})

// --- helpers

interface Reply { status: number; headers: http.IncomingHttpHeaders; text: string }
function raw(method: string, url: string, headers: Record<string, string> = {}, body?: string | Buffer): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (res) => {
      let text = ''
      res.setEncoding('utf8').on('data', (d) => { text += d }).on('end', () => resolve({ status: res.statusCode!, headers: res.headers, text }))
    })
    req.on('error', reject)
    req.end(body)
  })
}
async function api<T = any>(method: string, url: string, body?: unknown, expected = [200, 201, 202]): Promise<T> {
  const reply = await raw(method, `/api/${url}`, body === undefined ? {} : { 'content-type': 'application/json' }, body === undefined ? undefined : JSON.stringify(body))
  assert.ok(expected.includes(reply.status), `${method} ${url}: ${reply.status} ${reply.text}`)
  return JSON.parse(reply.text)
}
async function until<T>(get: () => Promise<T | undefined | false> | T | undefined | false, what: string): Promise<T> {
  for (const end = Date.now() + 8000; Date.now() < end; await new Promise((r) => setTimeout(r, 15))) {
    const value = await get()
    if (value) return value
  }
  throw new Error(`Timed out waiting for ${what}`)
}
const start = (agentId: string, extra = {}) => api<Conversation>('POST', 'conversations', { agentId, cwd: work, ...extra })
const read = (id: string) => api<Conversation>('GET', `conversations/${id}`)
const idle = (id: string) => until(async () => { const c = await read(id); return !c.running && c }, 'the turn to end')
async function say(id: string, text: string): Promise<Message> {
  await api('POST', `conversations/${id}/messages`, { text })
  return (await idle(id)).messages.at(-1)!
}
const pending = (id: string) => until(async () => (await read(id)).messages.at(-1)!.parts.find((p) => p.type === 'permission' && p.status === 'pending'), 'a permission request')
const texts = (m: Message, type: Part['type'] = 'text') => m.parts.flatMap((p) => (p.type === type && 'text' in p ? [p.text] : []))
const logged = (): any[] => readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

/** Applies events like the web page does. */
function follow(id: string): { state: () => Conversation; events: ServerEvent[]; close(): void } {
  let state: Conversation
  const events: ServerEvent[] = []
  const req = http.get({ host: '127.0.0.1', port, path: `/api/conversations/${id}/events` }, (res) => {
    let buffer = ''
    res.setEncoding('utf8').on('data', (d) => {
      buffer += d
      const blocks = buffer.split('\n\n')
      buffer = blocks.pop()!
      for (const block of blocks) {
        if (!block.startsWith('data: ')) continue
        const e: ServerEvent = JSON.parse(block.slice(6))
        events.push(e)
        const message = 'messageId' in e ? state.messages.find((m) => m.id === e.messageId)! : undefined
        if (e.type === 'snapshot') state = e.conversation
        else if (e.type === 'message.added') state.messages.push(e.message)
        else if (e.type === 'conversation.updated') Object.assign(state, e.summary)
        else if (e.type === 'message.status') message!.status = e.status
        else if (e.type === 'part.delta') { const p = message!.parts.find((x) => x.id === e.partId)!; if ('text' in p) p.text += e.text }
        else if (e.type === 'part.upsert') {
          const i = message!.parts.findIndex((p) => p.id === e.part.id)
          if (i < 0) message!.parts.push(e.part)
          else message!.parts[i] = e.part
        }
      }
    }).on('error', () => {})
  })
  req.on('error', () => {})
  return { state: () => state, events, close: () => req.destroy() }
}

// --- tests

test('detects agents', async () => {
  const agents = await api<Agent[]>('GET', 'agents')
  const claudes = agents.filter((a) => a.kind === 'claude')
  assert.deepEqual(claudes.map((a) => [a.id, a.name, a.env.CLAUDE_CONFIG_DIR]), [
    ['claude-default', 'Claude', undefined], ['claude-A', 'Claude (A)', path.join(home, '.claude-A')], ['claudeA', 'Claude (.claudeA)', path.join(home, '.claudeA')]])
  assert.ok(claudes.every((a) => a.available && a.hasHistory))
  const codex = agents.find((a) => a.id === 'codex')!
  assert.deepEqual(codex.models, [{ id: 'good', label: 'Good', efforts: [{ id: 'low', label: 'Low', description: 'Quickest answers, little thinking' }, { id: 'ultra', label: 'Ultra', description: 'Most' }] }, { id: 'other', label: 'other', efforts: [] }])
  assert.equal(codex.defaultModel, 'good')
  assert.deepEqual(codex.permissionModes.map((m) => m.id), ['ask', 'auto-edit', 'full'])
})

test('other websites are kept out', async () => {
  const json = { 'content-type': 'application/json' }
  for (const headers of [{ host: 'evil.com' }, { host: `localhost.evil.com:${port}` }, { origin: 'https://evil.com' }, { origin: 'null' },
    { origin: 'http://localhost.evil.com' }, { origin: 'http://localhost:3000' }, { 'sec-fetch-site': 'cross-site' }] as Record<string, string>[]) {
    for (const url of ['/api/agents', '/']) assert.equal((await raw('GET', url, headers)).status, 403, JSON.stringify(headers))
    assert.equal((await raw('POST', '/api/agents', { ...json, ...headers }, '{}')).status, 403)
  }
  const local = await raw('GET', '/api/agents', { host: `localhost:${port}`, origin: `http://localhost:${port}`, 'sec-fetch-site': 'same-origin' })
  assert.equal(local.status, 200)
  assert.equal(local.headers['access-control-allow-origin'], undefined)
  assert.equal((await raw('POST', '/api/agents', { 'content-type': 'text/plain' }, '{}')).status, 415)
  assert.equal((await raw('POST', '/api/agents', { 'transfer-encoding': 'chunked' }, '{}')).status, 415)
  assert.equal((await raw('POST', '/api/agents', json, '{nope')).status, 400)
  assert.equal((await raw('POST', '/api/agents', { ...json, 'transfer-encoding': 'chunked' }, Buffer.alloc(5 << 20, 'a'))).status, 413)
})

test('serves the page and nothing outside dist', async () => {
  assert.match((await raw('GET', '/')).text, /app/)
  assert.match((await raw('GET', '/chat/123')).text, /app/)
  const js = await raw('GET', '/assets/a.js')
  assert.match(js.headers['content-type']!, /^text\/javascript/)
  assert.equal((await raw('GET', '/assets/missing.js')).status, 404)
  for (const url of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/assets/../../secret.txt', '/%00', '/%zz', `/${path.join(root, 'secret.txt')}`]) {
    const reply = await raw('GET', url)
    assert.ok(reply.status >= 400, url)
    assert.doesNotMatch(reply.text, /^secret/)
  }
})

test('recovers what an earlier run left behind', async () => {
  const old = await read(OLD) // saved before these existed
  assert.deepEqual([old.effort, old.tokens, old.workspace], ['', null, false])
  const c = await read(OLD)
  assert.equal(c.running, false)
  assert.equal(c.messages[0].status, 'stopped')
  assert.deepEqual(c.messages[0].parts.map((p) => ('status' in p ? p.status : p.type)), ['text', 'expired', 'error'])
  assert.equal((await api<ConversationSummary[]>('GET', 'conversations')).filter((x) => x.id.includes('-2222-4333-')).length, 1)
  assert.equal(statSync(data).mode & 0o777, 0o700)
  await api('GET', 'conversations/..%2f..%2fagents', undefined, [404])
})

test('claude: streams once, resumes, and live events match the stored result', async () => {
  const c = await start('claude-A', { model: 'opus', effort: 'xhigh', permissionMode: 'auto-edit' })
  const live = follow(c.id)
  await until(() => live.events.length, 'the snapshot')
  const prompt = `stream ${'word '.repeat(30)}`
  const m = await say(c.id, prompt)
  assert.equal(m.status, 'done')
  assert.deepEqual(texts(m), ['Café 😀 time', 'No deltas here.'])
  assert.deepEqual(texts(m, 'reasoning'), ['Hmm.'])
  assert.deepEqual(m.parts.filter((p) => p.type === 'tool'), [
    { type: 'tool', id: 't1', name: 'Bash', title: 'echo hi', input: { command: 'echo hi' }, output: 'hi', status: 'done' }])
  assert.ok(live.events.some((e) => e.type === 'part.delta'))

  const after1 = await read(c.id)
  assert.ok(after1.title.length <= 60 && after1.title.startsWith('stream word') && after1.title.endsWith('…'))
  assert.equal(after1.sessionId, 'aaaaaaaa-1111-4222-8333-444444444444')
  assert.equal(after1.resumeCommand, `cd '${work.replace("'", "'\\''")}' && CLAUDE_CONFIG_DIR='${home}/.claude-A' claude --resume ${after1.sessionId}`)
  await until(() => !live.state().running && live.state().messages.at(-1)?.status === 'done', 'live state')
  assert.deepEqual(live.state(), after1)
  live.close()

  assert.deepEqual(texts(await say(c.id, 'again')), ['echo: again'])
  const runs = logged().filter((l) => l.args)
  assert.deepEqual(runs.at(-2).env, { CLAUDE_CONFIG_DIR: path.join(home, '.claude-A') })
  assert.equal(runs.at(-2).cwd, work)
  assert.deepEqual(runs.at(-2).args.slice(-6), ['--permission-mode', 'acceptEdits', '--model', 'opus', '--effort', 'xhigh'])
  assert.deepEqual(runs.at(-1).args.slice(-2), ['--resume', after1.sessionId])
  const saved = JSON.parse(readFileSync(path.join(data, 'conversations', `${c.id}.json`), 'utf8'))
  assert.equal(saved.messages.length, 4)
})

test('claude: permission allow, always, deny, questions, cancel, unknown requests', async () => {
  const answer = () => logged().filter((l) => l.stdin?.type === 'control_response').at(-1).stdin.response
  const c = await start('claude-default')
  const url = `conversations/${c.id}`
  const rules = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'touch x' }], behavior: 'allow', destination: 'localSettings' }]
  const cases = [
    ['permission', { decision: 'allow' }, 'allowed', { behavior: 'allow', updatedInput: { command: 'touch x' } }],
    ['permission', { decision: 'always' }, 'allowed', { behavior: 'allow', updatedInput: { command: 'touch x' }, updatedPermissions: rules }],
    ['permission', { decision: 'deny' }, 'denied', { behavior: 'deny', message: 'The user denied this action.' }],
  ] as const
  for (const [prompt, reply, status, sent] of cases) {
    await api('POST', `${url}/messages`, { text: prompt })
    const part = await pending(c.id)
    assert.ok(part.type === 'permission' && part.canAlways && part.title === 'touch x')
    await api('POST', `${url}/messages`, { text: 'too early' }, [409])
    await api('POST', `${url}/permissions/${part.id}`, { decision: 'maybe' }, [400])
    await api('POST', `${url}/permissions/nope`, reply, [404])
    await api('POST', `${url}/permissions/${part.id}`, reply)
    const m = (await idle(c.id)).messages.at(-1)!
    assert.deepEqual(answer(), { subtype: 'success', request_id: 'req-1', response: sent })
    assert.equal(m.parts.find((p) => p.type === 'permission')!.status, status)
    assert.deepEqual(texts(m), ['answered'])
    await api('POST', `${url}/permissions/${part.id}`, reply, [409])
  }

  await api('POST', `${url}/messages`, { text: 'once' })
  assert.equal((await pending(c.id) as any).canAlways, false)
  await api('POST', `${url}/permissions/req-1`, { decision: 'always' }, [400])
  await api('POST', `${url}/permissions/req-1`, { decision: 'deny' })
  await idle(c.id)

  await api('POST', `${url}/messages`, { text: 'question' })
  const q = await pending(c.id)
  assert.ok(q.type === 'permission' && q.questions?.[0].question === 'Which?' && q.questions[0].options.length === 2)
  await api('POST', `${url}/permissions/req-1`, { decision: 'allow' }, [400])
  await api('POST', `${url}/permissions/req-1`, { decision: 'allow', answers: { 'Which?': 'B' } })
  await idle(c.id)
  assert.deepEqual(answer().response.updatedInput.answers, { 'Which?': 'B' })
  assert.equal(answer().response.updatedInput.questions.length, 1)

  const cancelled = await say(c.id, 'cancel')
  assert.equal(cancelled.parts.find((p) => p.type === 'permission')!.status, 'expired')
  assert.equal(cancelled.status, 'done')

  await say(c.id, 'hook')
  assert.equal(answer().subtype, 'error')
})

test('claude: auto mode is passed on, and only claude has it', async () => {
  const c = await start('claude-default', { permissionMode: 'auto' })
  await say(c.id, 'hello')
  const { args } = logged().filter((l) => l.args).at(-1)
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'auto')
  await api('POST', 'conversations', { agentId: 'codex', cwd: work, permissionMode: 'auto' }, [400])
})

test('claude: failures are shown once, and a lost session starts afresh', async () => {
  const c = await start('claude-default')
  const error = await say(c.id, 'error')
  assert.equal(error.status, 'error')
  assert.deepEqual([texts(error), texts(error, 'error')], [[], ['Not logged in']])
  assert.match(texts(await say(c.id, 'crash'), 'error')[0], /exited with code 3[\s\S]*\nboom: bad thing$/)
  assert.match(texts(await say(c.id, 'gone'), 'error')[0], /no longer has this session/)
  assert.equal((await read(c.id)).sessionId, '')
})

test('terminal sessions: list, import once, continue', async () => {
  const sessionId = 'bbbbbbbb-1111-4222-8333-444444444444'
  const dir = path.join(home, '.claude-A/projects/-work')
  mkdirSync(dir, { recursive: true })
  const row = (type: string, uuid: string, parentUuid: string | null, content: unknown) => JSON.stringify({
    type, uuid, parentUuid, sessionId, cwd: work, timestamp: '2026-01-01T00:00:00.000Z', isSidechain: false, userType: 'external', entrypoint: 'cli', message: { id: uuid, role: type, content } })
  writeFileSync(path.join(dir, `${sessionId}.jsonl`), [row('user', 'u1', null, 'fix the bug'), row('assistant', 'a1', 'u1', [{ type: 'text', text: 'fixed' }])].join('\n') + '\n')
  const list = () => api<any[]>('GET', 'terminal-sessions?agentId=claude-A')
  assert.deepEqual((await list()).filter((s) => s.sessionId === sessionId).map((s) => [s.title, s.cwd, s.conversationId]), [['fix the bug', work, undefined]])
  const body = { agentId: 'claude-A', sessionId }
  const [a, b] = await Promise.all([api<Conversation>('POST', 'terminal-sessions/import', body), api<Conversation>('POST', 'terminal-sessions/import', body)])
  assert.equal(a.id, b.id)
  assert.deepEqual(a.messages.map((m) => texts(m)), [['fix the bug'], ['fixed']])
  assert.equal((await list()).find((s) => s.sessionId === sessionId).conversationId, a.id)
  await say(a.id, 'more')
  assert.deepEqual(logged().filter((l) => l.args).at(-1).args.slice(-2), ['--resume', sessionId])
  const users = (c: Conversation) => c.messages.filter((m) => m.role === 'user').map((m) => texts(m)[0])
  assert.deepEqual(users(await api('POST', 'terminal-sessions/import', body)), ['fix the bug', 'more']) // an older file never replaces newer messages
  appendFileSync(path.join(dir, `${sessionId}.jsonl`), [row('user', 'u2', 'a1', 'more'), row('user', 'u3', 'u2', 'from the terminal')].join('\n') + '\n')
  const caughtUp = await api<Conversation>('POST', 'terminal-sessions/import', body)
  assert.deepEqual([caughtUp.id, users(caughtUp)], [a.id, ['fix the bug', 'more', 'from the terminal']])
  await api('POST', 'terminal-sessions/import', { agentId: 'claude-A', sessionId: '../../x' }, [400])
  await api('POST', 'terminal-sessions/import', { agentId: 'claude-A', sessionId: OLD }, [404])
})

test('stop ends the whole process tree; other chats keep running', async () => {
  const other = await start('claude-default')
  await api('POST', `conversations/${other.id}/messages`, { text: 'permission' })
  await Promise.all(['', 'sonnet'].map(async (model) => { // sonnet: a CLI that ignores SIGINT
    const c = await start('claude-default', { model })
    await api('POST', `conversations/${c.id}/messages`, { text: 'hang' })
    const text = await until(async () => texts((await read(c.id)).messages.at(-1)!)[0], 'the pids')
    const pids = text.split(' ').slice(1).map(Number)
    assert.equal(pids.length, 3)
    assert.ok(pids.every(alive))
    await api('POST', `conversations/${c.id}/stop`)
    const m = (await idle(c.id)).messages.at(-1)!
    assert.equal(m.status, 'stopped')
    assert.deepEqual(texts(m, 'error'), [])
    assert.equal(m.parts.find((p) => p.type === 'tool')!.status, 'error')
    await until(() => !pids.some(alive), 'all processes to end')
  }))
  assert.equal((await read(other.id)).running, true)
  await pending(other.id)
  await api('POST', `conversations/${other.id}/stop`)
  assert.equal((await idle(other.id)).messages.at(-1)!.parts.find((p) => p.type === 'permission')!.status, 'expired')
})

test('two messages at once: one wins', async () => {
  const c = await start('claude-default')
  const send = () => raw('POST', `/api/conversations/${c.id}/messages`, { 'content-type': 'application/json' }, '{"text":"hi"}')
  assert.deepEqual((await Promise.all([send(), send(), send()])).map((r) => r.status).sort(), [202, 409, 409])
  assert.equal((await idle(c.id)).messages.length, 2)
})

test('codex: items, resume, failure', async () => {
  const c = await start('codex', { permissionMode: 'auto-edit' })
  const m = await say(c.id, 'go')
  assert.equal(m.status, 'done')
  assert.deepEqual(m.parts.map((p) => [p.type, 'title' in p ? p.title : 'text' in p ? p.text : '', 'status' in p ? p.status : '']), [
    ['reasoning', 'Thinking it over', ''], ['tool', 'echo hi', 'done'], ['tool', 'false', 'error'], ['tool', '/a/b.txt', 'done'], ['text', 'done', '']])
  const failed = await say(c.id, 'fail')
  assert.equal(failed.status, 'error')
  assert.deepEqual(failed.parts.map((p) => ('text' in p ? p.text : p.type)), ['The model is not supported'])
  const [first, second] = logged().filter((l) => l.prompt !== undefined)
  const options = ['--json', '--skip-git-repo-check', '-c', 'sandbox_mode="workspace-write"', '-m', 'good']
  assert.deepEqual(first, { args: ['exec', ...options, '-'], prompt: 'go' })
  assert.deepEqual(second.args, ['exec', 'resume', ...options, '01a29d1a-657a-70d3-82c1-19d004adf5e5', '-'])
  assert.match((await read(c.id)).resumeCommand, / && codex resume 01a29d1a-/)
  await api('PATCH', `conversations/${c.id}`, { permissionMode: 'plan' }, [400])
  await api('PATCH', `conversations/${c.id}`, { effort: 'max' }, [400])
  assert.equal((await api('PATCH', `conversations/${c.id}`, { effort: 'ultra' })).effort, 'ultra')
  await say(c.id, 'go')
  assert.ok(logged().filter((l) => l.prompt !== undefined).at(-1).args.includes('model_reasoning_effort="ultra"'))
  assert.equal((await api('PATCH', `conversations/${c.id}`, { model: 'other' })).effort, '') // 'other' has no levels
})

test('images reach claude and codex, and are deleted with the chat', async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(20)]).toString('base64')
  const image = { mediaType: 'image/png', data: png }
  const send = async (id: string, body: unknown, expected = [202]) => { await api('POST', `conversations/${id}/messages`, body, expected); return expected[0] === 202 ? idle(id) : null }
  const c = await start('claude-default')
  await send(c.id, { text: '', images: [image] })
  assert.deepEqual(logged().findLast((l) => l.stdin?.type === 'user').stdin.message.content, [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } },
    { type: 'text', text: `The attached picture is also here, for when you need the file:\n- ${path.join(data, 'images', c.id, readdirSync(path.join(data, 'images', c.id))[0])}\n\nThese are copies. Save changed versions in the current folder.` }])
  const run = logged().filter((l) => l.args).at(-1).args
  assert.equal(run[run.indexOf('--add-dir') + 1], path.join(data, 'images', c.id))
  const saved = await read(c.id)
  assert.equal(saved.title, 'Image')
  const part = saved.messages[0].parts[0]
  assert.ok(part.type === 'image')
  const shown = await raw('GET', part.url)
  assert.deepEqual([shown.status, shown.headers['content-type']], [200, 'image/png'])
  for (const name of ['..%2f..%2fagents.json', 'x.png']) await api('GET', `conversations/${c.id}/images/${name}`, undefined, [404])
  for (const images of [[{ mediaType: 'image/svg+xml', data: png }], [{ mediaType: 'image/jpeg', data: png }], Array(11).fill(image), 'x']) await send(c.id, { text: 'x', images }, [400])
  await send(c.id, { text: '', images: [] }, [400])
  assert.equal(readdirSync(path.join(data, 'images', c.id)).length, 1)
  await api('DELETE', `conversations/${c.id}`)
  assert.ok(!readdirSync(path.join(data, 'images')).includes(c.id))

  const x = await start('codex')
  await send(x.id, { text: 'go', images: [image, image] })
  const { args } = logged().findLast((l) => l.prompt !== undefined)
  assert.deepEqual([args[0], args[1], args[3], args[5]], ['exec', '-i', '-i', '--json'])
  assert.ok(args[2].startsWith(path.join(data, 'images', x.id)) && args.at(-1) === '-')
})

test('files: saved under their name, handed over by path, downloadable, deleted with the chat', async () => {
  const file = (name: unknown, text = 'hello') => ({ name, data: Buffer.from(text).toString('base64') })
  const c = await start('claude-default')
  const send = (body: unknown, expected = [202]) => api('POST', `conversations/${c.id}/messages`, body, expected)
  for (const files of [[file('a.txt', '')], Array(11).fill(file('a')), 'x']) await send({ text: 'x', files }, [400])
  assert.deepEqual(readdirSync(path.join(data, 'files')), [])

  await send({ text: 'look', files: [file('my "r\u00e9sum\u00e9".pdf'), file('../../evil\n- /etc/passwd'), file('.zshrc'), file(5)] })
  await idle(c.id)
  const sent = logged().findLast((l) => l.stdin?.type === 'user').stdin.message.content as string
  const paths = sent.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2))
  assert.ok(sent.startsWith('look\n\nThe user attached these files.'))
  assert.deepEqual(paths.map((p) => path.basename(p)), ['my "r\u00e9sum\u00e9".pdf', 'passwd', 'zshrc', 'file'])
  for (const p of paths) assert.ok(p.startsWith(path.join(data, 'files', c.id) + path.sep) && readFileSync(p, 'utf8') === 'hello' && (statSync(p).mode & 0o777) === 0o600)
  const parts = (await read(c.id)).messages[0].parts
  assert.deepEqual(parts.map((p) => p.type), ['file', 'file', 'file', 'file', 'text'])
  assert.equal(texts((await read(c.id)).messages[0])[0], 'look')
  const got = await raw('GET', (parts[0] as { url: string }).url)
  assert.deepEqual([got.text, got.headers['content-type'], got.headers['content-disposition']], ['hello', 'application/octet-stream', "attachment; filename*=UTF-8''my%20%22r%C3%A9sum%C3%A9%22.pdf"])
  for (const id of ['x', '..%2f..%2fagents.json', OLD]) await api('GET', `conversations/${c.id}/files/${id}`, undefined, [404])

  const mb = (n: number) => ({ name: 'big.bin', data: Buffer.alloc(n * 1024 * 1024, 1).toString('base64') })
  await send({ text: 'x', files: [mb(26)] }, [400])
  await send({ text: 'big', files: [mb(25), mb(20)] })
  assert.equal((await idle(c.id)).messages.at(-1)!.status, 'done')

  await say(c.id, 'later') // still allowed to read them
  const { args } = logged().filter((l) => l.args).at(-1)
  assert.equal(args[args.indexOf('--add-dir') + 1], path.join(data, 'files', c.id))
  await api('DELETE', `conversations/${c.id}`)
  assert.deepEqual(readdirSync(path.join(data, 'files')), [])

  const x = await start('codex')
  await api('POST', `conversations/${x.id}/messages`, { text: '', files: [file('report.docx')] })
  assert.equal((await idle(x.id)).title, 'report.docx')
  assert.match(logged().findLast((l) => l.prompt !== undefined).prompt, /^The user attached this file\. Read it:\n- .*report\.docx\n\nThese are copies\./)
})

test('no folder: what the agent makes is sent in the chat', async () => {
  const c = await api<Conversation>('POST', 'conversations', { agentId: 'claude-default' })
  assert.deepEqual([c.workspace, c.cwd, c.permissionMode], [true, path.join(data, 'workspaces', c.id), 'auto-edit'])
  const made = (m: Message) => m.parts.flatMap((p) => (p.type === 'file' ? [p] : []))
  const write = (files: Record<string, string>, extra = {}) => api('POST', `conversations/${c.id}/messages`, { text: `write ${JSON.stringify(files)}`, ...extra })
    .then(() => idle(c.id)).then((now) => now.messages.at(-1)!)
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(20)]).toString('base64')

  const live = follow(c.id)
  const first = await write({ 'beach-bw.png': 'v1', '.tmp/helper.py': 'x' }, { images: [{ mediaType: 'image/png', data: png, name: '../beach.heic' }] })
  const run = logged().filter((l) => l.args).at(-1)
  assert.equal(run.cwd, c.cwd)
  assert.ok(run.args.includes('--append-system-prompt') && !run.args.includes('--add-dir'))
  assert.match(logged().findLast((l) => l.stdin?.type === 'user').stdin.message.content[1].text, new RegExp(`- ${c.cwd}/beach\\.png$`))
  const [picture, ...others] = made(first)
  assert.deepEqual([picture.name, picture.size, picture.picture, others], ['beach-bw.png', 2, true, []])
  await until(() => live.state().messages.at(-1)?.status === 'done', 'live state')
  assert.deepEqual(made(live.state().messages.at(-1)!), [picture])
  live.close()

  await write({ 'beach-bw.png': 'v2!' })
  const shown = await raw('GET', `${picture.url}?view=1`)
  assert.deepEqual([shown.text, shown.headers['content-type']], ['v1', 'image/png']) // the earlier version stays
  assert.match(String(shown.headers['content-security-policy']), /sandbox/)
  assert.match((await raw('GET', picture.url)).headers['content-disposition']!, /^attachment/)

  assert.deepEqual(made(await write({ 'hello.py': 'print(1)' })).map((f) => f.name), ['hello.py'])
  const [bundle, ...rest] = made(await write({ 'game/main.py': 'print("\u00e9")', 'game/lib/\u00fc.py': 'a'.repeat(5000), 'game/node_modules/x/i.js': 'no' }))
  assert.deepEqual([bundle.name, rest], ['game.zip', []])
  const zipped = path.join(root, 'game.zip')
  writeFileSync(zipped, readFileSync(path.join(data, 'files', c.id, bundle.id, 'game.zip')))
  assert.match(execFileSync('unzip', ['-t', zipped], { encoding: 'utf8' }), /No errors detected/)
  assert.equal(execFileSync('unzip', ['-p', zipped, 'game/main.py'], { encoding: 'utf8' }), 'print("\u00e9")')
  assert.deepEqual(made(await say(c.id, 'hello')), [])

  assert.equal((await raw('GET', `${bundle.url}?view=1`)).headers['content-type'], 'application/octet-stream') // only pictures are shown
  await api('DELETE', `conversations/${c.id}`)
  for (const dir of ['workspaces', 'files']) assert.ok(!readdirSync(path.join(data, dir)).includes(c.id))

  const x = await api<Conversation>('POST', 'conversations', { agentId: 'codex' })
  await say(x.id, 'go')
  assert.ok(logged().findLast((l) => l.prompt !== undefined).args.some((a: string) => /^developer_instructions="[^"\\]+"$/.test(a)))
})

test('delivery: what goes separately and what goes in a zip', () => {
  const plan = (before: string[], changed: string[]) => planDelivery(new Map(before.map((f) => [f, 'old'])), new Map([...before, ...changed].map((f) => [f, changed.includes(f) ? 'new' : 'old'])))
  assert.deepEqual(plan(['a.png'], []), { files: [], zip: null })
  assert.deepEqual(plan(['old.txt'], ['chart.png', 'chart.py', 'report.pdf', 'out/b.jpg']).files, ['chart.png', 'chart.py', 'report.pdf', 'out/b.jpg'])
  assert.deepEqual(plan(['site/app.js', 'other/x.js'], ['site/index.html', 'site/logo.png', 'preview.png']), {
    files: ['preview.png'], zip: { folder: 'site', files: ['site/app.js', 'site/index.html', 'site/logo.png'] } })
  assert.deepEqual(plan([], ['index.html', 'style.css', 'img/a.png', 'README.md', 'shot.png']), {
    files: ['shot.png'], zip: { folder: '', files: ['index.html', 'style.css', 'img/a.png', 'README.md', 'shot.png'] } })
  assert.equal(plan([], Array.from({ length: 11 }, (_, n) => `${n}.png`)).zip?.files.length, 11)
  assert.equal(freeName('a.b.JPG', ['A.b.jpg', 'a.b-2.jpg']), 'a.b-3.JPG')
})

test('delivery: strangers, build output and logs stay out; outer files are seen first', async () => {
  const dir = path.join(root, 'plan')
  const put = (name: string, text = 'x') => { mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); writeFileSync(path.join(dir, name), text) }
  for (const f of ['.aider.chat.history.md', 'app/Cargo.toml', 'app/target/debug/app', 'app/.gitignore', 'notes/target/a.txt', 'z.pdf']) put(f)
  assert.deepEqual([...(await snapshot(dir)).keys()], ['z.pdf', 'app/.gitignore', 'app/Cargo.toml', 'notes/target/a.txt'])
  put('a.py', 'open("data.csv"); open("img/x.png")')
  const files = ['a.py', 'b.py', 'old.py', 'README.md', 'data.csv', 'img/x.png', 'scan.pdf', 'other/y.py']
  assert.deepEqual(await relatedFiles(dir, files, ['a.py', 'b.py']), ['a.py', 'b.py', 'old.py', 'README.md', 'data.csv', 'img/x.png'])
  assert.equal(freeName('re\u0301sume\u0301.docx', ['r\u00e9sum\u00e9.docx']), 're\u0301sume\u0301-2.docx')
  rmSync(dir, { recursive: true })
})

test('no folder: overlapping messages, unreadable and late files, deleted and continued sessions', async () => {
  const c = await api<Conversation>('POST', 'conversations', { agentId: 'claude-A' })
  const names = (m: Message) => m.parts.flatMap((p) => (p.type === 'file' ? [p.name] : []))
  const file = { name: 'report.pdf', data: Buffer.from('mine').toString('base64') }
  const send = () => raw('POST', `/api/conversations/${c.id}/messages`, { 'content-type': 'application/json' }, JSON.stringify({ text: 'hi', files: [file] }))
  assert.deepEqual((await Promise.all([send(), send()])).map((r) => r.status).sort(), [202, 409])
  assert.deepEqual(names((await idle(c.id)).messages.at(-1)!), [])
  assert.deepEqual(readdirSync(c.cwd), ['report.pdf'])

  // One bad file does not hold back the others, and what is written between turns comes with the next reply.
  writeFileSync(path.join(c.cwd, 'a.txt'), 'x', { mode: 0 })
  writeFileSync(path.join(c.cwd, 'b.txt'), 'x')
  const reply = await say(c.id, 'hello')
  assert.deepEqual(names(reply), ['b.txt'])
  assert.match(texts(reply, 'error')[0], /a\.txt/)
  assert.deepEqual(names(await say(c.id, 'hello')), [])

  // Continued in the terminal: the files stay.
  const { sessionId } = await read(c.id)
  const dir = path.join(home, '.claude-A/projects', c.cwd.replace(/[^a-zA-Z0-9]/g, '-').slice(0, 200))
  mkdirSync(dir, { recursive: true })
  const row = (n: number, timestamp: string) => JSON.stringify({ type: 'user', uuid: `w${n}`, parentUuid: n ? `w${n - 1}` : null, sessionId, cwd: c.cwd, timestamp, isSidechain: false, userType: 'external', entrypoint: 'cli', message: { role: 'user', content: `prompt ${n}` } })
  writeFileSync(path.join(dir, `${sessionId}.jsonl`), [0, 1, 2].map((n) => row(n, '2026-01-01T00:00:00.000Z')).concat(row(3, new Date(Date.now() + 1000).toISOString())).join('\n') + '\n')
  const body = { agentId: 'claude-A', sessionId }
  // The fake CLI gives every chat the same session id, so other chats with it have to go first.
  for (const other of await api<ConversationSummary[]>('GET', 'conversations')) if (other.id !== c.id && other.agentId === 'claude-A' && other.sessionId === sessionId) await api('DELETE', `conversations/${other.id}`)
  const later = await api<Conversation>('POST', 'terminal-sessions/import', body)
  assert.deepEqual([later.id, later.messages.length, texts(later.messages.at(-1)!)], [c.id, 7, ['prompt 3']])
  assert.deepEqual(later.messages.flatMap(names), ['report.pdf', 'b.txt'])

  // Deleted, then opened again from the list of terminal sessions.
  await api('DELETE', `conversations/${c.id}`)
  const again = await api<Conversation>('POST', 'terminal-sessions/import', body)
  assert.deepEqual([again.id, again.workspace, again.cwd], [c.id, true, c.cwd])
  assert.equal((await say(again.id, 'hello')).status, 'done')
  await api('DELETE', `conversations/${c.id}`)
})

test('no folder: a project too big for a zip still sends what changed', async () => {
  const c = await api<Conversation>('POST', 'conversations', { agentId: 'claude-default' })
  writeFileSync(path.join(c.cwd, 'data.csv'), '')
  truncateSync(path.join(c.cwd, 'data.csv'), 201 * 1024 * 1024)
  const reply = await say(c.id, `write ${JSON.stringify({ 'a.py': 'open("data.csv")', 'b.py': 'x' })}`)
  const [bundle] = reply.parts.flatMap((p) => (p.type === 'file' ? [p] : []))
  const file = path.join(data, 'files', c.id, bundle.id, bundle.name)
  assert.deepEqual(execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' }).trim().split('\n'), ['a.py', 'b.py'])
  assert.match(texts(reply, 'error')[0], /only the files changed/)
  await api('DELETE', `conversations/${c.id}`)
})

test('working folders: listed with their size, deleted without the chat', async () => {
  const c = await api<Conversation>('POST', 'conversations', { agentId: 'claude-default' })
  const list = () => api<any[]>('GET', 'workspaces')
  const mine = async () => (await list()).find((w) => w.id === c.id)
  assert.equal(await mine(), undefined) // empty
  const [file] = (await say(c.id, `write ${JSON.stringify({ 'a.txt': 'four' })}`)).parts.flatMap((p) => (p.type === 'file' ? [p] : []))
  mkdirSync(path.join(c.cwd, 'node_modules/x'), { recursive: true })
  writeFileSync(path.join(c.cwd, 'node_modules/x/i.js'), '123456')
  writeFileSync(path.join(root, 'outside.txt'), 'keep')
  symlinkSync(root, path.join(c.cwd, 'link'))
  const found = await mine()
  assert.deepEqual([found.path, found.files, found.size, found.running], [c.cwd, 3, 10 + root.length, false])

  await api('POST', `conversations/${c.id}/messages`, { text: 'permission' })
  assert.equal((await mine()).running, true)
  await api('DELETE', `workspaces/${c.id}`, undefined, [409])
  await api('POST', `conversations/${c.id}/stop`)
  await idle(c.id)

  await api('DELETE', `workspaces/${c.id}`)
  assert.equal(await mine(), undefined)
  assert.deepEqual(readdirSync(c.cwd), [])
  assert.equal(readFileSync(path.join(root, 'outside.txt'), 'utf8'), 'keep')
  rmSync(path.join(root, 'outside.txt'))
  assert.equal((await raw('GET', file.url)).text, 'four') // what was sent stays
  assert.deepEqual((await say(c.id, `write ${JSON.stringify({ 'b.txt': 'x' })}`)).parts.flatMap((p) => (p.type === 'file' ? [p.name] : [])), ['b.txt'])

  const gone = OLD.replaceAll('1', '9')
  mkdirSync(path.join(data, 'workspaces', gone)) // left behind by a chat that is gone
  assert.equal((await list()).find((w) => w.id === gone).title, null)
  await api('DELETE', `workspaces/${gone}`)
  assert.ok(!readdirSync(path.join(data, 'workspaces')).includes(gone))
  for (const id of ['..', '..%2fconversations', 'x']) assert.ok((await raw('DELETE', `/api/workspaces/${id}`)).status >= 400)
  await api('DELETE', `conversations/${c.id}`)
})

test('moving a chat to another folder: the session goes along, files are copied without replacing any', async () => {
  const target = path.join(work, 'target')
  mkdirSync(path.join(target, 'game'), { recursive: true })
  writeFileSync(path.join(target, 'notes.txt'), 'mine')
  const c = await api<Conversation>('POST', 'conversations', { agentId: 'claude-A' })
  await say(c.id, `write ${JSON.stringify({ 'notes.txt': 'made', 'game/a.py': '1', 'game/b.py': '2' })}`)
  const { sessionId } = await read(c.id)
  const dir = path.join(home, '.claude-A/projects/moved')
  mkdirSync(dir, { recursive: true })
  const stored = path.join(dir, `${sessionId}.jsonl`)
  writeFileSync(stored, '{}\n')
  const args = () => logged().filter((l) => l.args).at(-1)
  const prompt = () => logged().findLast((l) => l.stdin?.type === 'user').stdin.message.content as string
  const patch = (body: unknown, expected = [200]) => api('PATCH', `conversations/${c.id}`, body, expected)

  await patch({ cwd: path.join(work, 'missing') }, [400])
  const moved = await patch({ cwd: target, copyFiles: true, permissionMode: 'ask' })
  assert.deepEqual([moved.cwd, moved.workspace, moved.permissionMode, moved.moved], [target, false, 'ask', undefined])
  assert.ok(moved.resumeCommand.includes(c.cwd)) // where the session still is
  assert.deepEqual(readdirSync(target).sort(), ['game', 'game-2', 'notes-2.txt', 'notes.txt'])
  assert.deepEqual([readFileSync(path.join(target, 'notes.txt'), 'utf8'), readdirSync(path.join(target, 'game-2'))], ['mine', ['a.py', 'b.py']])

  const reply = await say(c.id, `write ${JSON.stringify({ 'new.txt': 'x' })}`)
  assert.deepEqual(reply.parts.filter((p) => p.type === 'file'), []) // saved there, not attached
  assert.ok(readdirSync(target).includes('new.txt'))
  assert.equal(args().cwd, target)
  assert.deepEqual(args().args.slice(-3), ['--resume', stored, '--fork-session'])
  assert.ok(!args().args.includes('--append-system-prompt') && args().args.includes(c.cwd))
  assert.match(prompt(), /moved this chat to another folder/)
  await say(c.id, 'hello')
  assert.deepEqual([args().args.slice(-2), prompt()], [['--resume', sessionId], 'hello']) // told only once
  assert.ok((await read(c.id)).resumeCommand.includes('target'))

  await patch({ cwd: '' })
  await patch({ cwd: target }) // and back again, before anything was sent
  await say(c.id, 'hello')
  assert.equal(prompt(), 'hello')
  assert.equal((await patch({ cwd: '' })).cwd, c.cwd)
  assert.deepEqual((await say(c.id, `write ${JSON.stringify({ 'late.txt': 'x' })}`)).parts.flatMap((p) => (p.type === 'file' ? [p.name] : [])), ['late.txt'])

  await api('POST', `conversations/${c.id}/messages`, { text: 'permission' })
  await patch({ cwd: target }, [409])
  await api('POST', `conversations/${c.id}/stop`)
  await idle(c.id)
  await api('DELETE', `conversations/${c.id}`)
  assert.ok(readdirSync(target).includes('new.txt')) // the user's folder is never touched
  rmSync(target, { recursive: true })
  rmSync(dir, { recursive: true })
})

test('new folders: made where asked, never over something else', async () => {
  const make = (name: unknown, expected = [201], where = work) => api('POST', 'directories', { path: where, name }, expected)
  const made = await make(' My r\u00e9sum\u00e9s ')
  assert.deepEqual([made.path, made.parent, made.directories], [path.join(work, 'My r\u00e9sum\u00e9s'), work, []])
  assert.ok((await api('GET', `directories?path=${encodeURIComponent(work)}`)).directories.some((d: { path: string }) => d.path === made.path))
  await make('My r\u00e9sum\u00e9s', [409])
  for (const name of ['', '  ', '.', '..', 'a/b', '../x', 'a\\b', 'a\0b', 5, 'x'.repeat(300)]) await make(name, [400])
  await make('x', [400], path.join(work, 'missing'))
  rmSync(made.path, { recursive: true })
})

test('codex keeps the instructions the user has set', async () => {
  const config = path.join(home, '.codex/config.toml')
  const old = readFileSync(config, 'utf8')
  writeFileSync(config, `developer_instructions = "Be brief"\n${old}`)
  try {
    const x = await api<Conversation>('POST', 'conversations', { agentId: 'codex' })
    await say(x.id, 'go')
    const { args, prompt } = logged().findLast((l) => l.prompt !== undefined)
    assert.ok(!args.some((a: string) => a.startsWith('developer_instructions')))
    assert.match(prompt, /^go\n\n\(Note from Agent UI/)
  } finally { writeFileSync(config, old) }
})

test('usage: limits per account, tokens per chat', async () => {
  const before = logged().length
  const claude = await api<AgentUsage>('GET', 'agents/claude-default/usage')
  assert.deepEqual({ ...claude, checkedAt: 0 }, { account: 'a@b.c', plan: 'Claude Pro', checkedAt: 0, windows: [
    { label: '5-hour', percent: 19, resetsAt: Date.UTC(2026, 11, 22, 14, 30) }, { label: 'Weekly', percent: 100, resetsAt: null }, { label: 'Weekly (Big)', percent: 5, resetsAt: null }] })
  assert.ok(!logged().slice(before).some((l) => l.stdin?.type === 'user'), 'no message is sent')
  assert.deepEqual(await api('GET', 'agents/claude-default/usage?refresh=1'), claude) // too soon for another check
  const codex = await api<AgentUsage>('GET', 'agents/codex/usage')
  assert.deepEqual({ ...codex, checkedAt: 0 }, { account: 'x@y.z', plan: 'ChatGPT Plus', checkedAt: 0, windows: [
    { label: '5-hour', percent: 7, resetsAt: 1800000000000 }, { label: 'Monthly', percent: 1, resetsAt: null }] })
  assert.match((await api('GET', 'agents/claudeA/usage', undefined, [502])).error, /Not signed in/)
  const [a, b] = [await start('claude-default'), await start('codex')]
  await Promise.all([say(a.id, 'hello'), say(b.id, 'go')])
  assert.deepEqual([(await read(a.id)).tokens, (await read(b.id)).tokens], [{ input: 1321, output: 7 }, { input: 40, output: 6 }])
})

test('mcp servers: saved, checked, signed in to, and given to claude and codex without showing their keys', async () => {
  const base = { command: '', args: [], env: {}, url: '', headers: {}, enabled: true }
  for (const wrong of [{ name: 'x' }, { name: 'x', command: 'a', url: 'https://a.b' }, { name: 'a.b', command: 'a' }, { name: 'a__b', command: 'a' }, { name: 'x', command: './a' },
    { name: 'x', url: 'file:///etc' }, { name: 'x', command: 'a', env: { 'A B': '1' } }, { name: 'x', url: 'https://a.b', headers: { K: 'a\r\nb' } }]) await api('POST', 'mcp', { ...base, ...wrong }, [400])
  const later = await api('POST', 'mcp', { ...base, name: 'later', command: 'node', args: ['a "b"', '~/x'], env: { KEY: 'top"secret' } })
  const locked = await api('POST', 'mcp', { ...base, name: 'locked', url: 'https://mcp.test/mcp', headers: { 'X-Key': 'hush' } })
  await api('POST', 'mcp', { ...base, name: 'LATER', command: 'node' }, [400])
  const missing = await api('POST', 'mcp', { ...base, name: 'missing', command: 'no-such-command-x' })
  assert.equal(statSync(path.join(data, 'mcp-claude.json')).mode & 0o777, 0o600)

  const short = (list: any[]) => list.map((s) => [s.serverId, s.status, s.tools.join()])
  assert.deepEqual(short(await api('GET', 'agents/claude-default/mcp')), [[later.id, 'connected', 'a,b'], [locked.id, 'sign-in', ''], [missing.id, 'failed', '']])
  assert.deepEqual(short(await api('GET', 'agents/codex/mcp')), [[later.id, 'connected', 'c'], [locked.id, 'sign-in', ''], [missing.id, 'failed', '']])
  assert.deepEqual(await api('POST', `agents/claude-default/mcp/${locked.id}`, {}), { url: 'https://sign.in/locked' })
  await api('POST', `agents/claude-default/mcp/${later.id}`, {}, [400])
  await api('POST', `agents/codex/mcp/${locked.id}`, {}, [502]) // not a web page

  await api('DELETE', `mcp/${missing.id}`)
  await say((await start('claude-default')).id, 'hello')
  const claudeArgs = logged().filter((l) => l.args).at(-1).args
  const config = JSON.parse(readFileSync(claudeArgs[claudeArgs.indexOf('--mcp-config') + 1], 'utf8')).mcpServers
  assert.deepEqual(config, {
    later: { type: 'stdio', command: 'node', args: ['a "b"', path.join(home, 'x')], env: { KEY: 'top"secret' } },
    locked: { type: 'http', url: 'https://mcp.test/mcp', headers: { 'X-Key': 'hush' } } })
  assert.ok(!claudeArgs.includes('--strict-mcp-config')) // the user's own servers stay

  await say((await start('codex')).id, 'hello')
  const codex = logged().filter((l) => l.prompt).at(-1)
  assert.doesNotMatch(codex.args.join(' '), /secret'|top|hush/)
  assert.deepEqual(Object.values(codex.mcp), ['{"KEY":"top\\"secret"}', 'hush'])
  assert.equal(codex.args.filter((a: string) => a.startsWith('mcp_servers.')).length, 2)

  await api('PUT', `mcp/${later.id}`, { ...later, enabled: false })
  await api('DELETE', `mcp/${locked.id}`)
  await say((await start('claude-default')).id, 'hello')
  assert.ok(!logged().filter((l) => l.args).at(-1).args.includes('--mcp-config'))
  assert.deepEqual(await api('GET', 'agents/codex/mcp'), [])
  await api('DELETE', `mcp/${later.id}`)
})

test('hidden agents stay hidden, and their chats keep working', async () => {
  const c = await start('claude-A')
  assert.equal((await api<Agent>('PUT', 'agents/claude-A/hidden', { hidden: true })).hidden, true)
  assert.deepEqual((await api<Agent[]>('GET', 'agents')).filter((a) => a.hidden).map((a) => a.id), ['claude-A'])
  assert.deepEqual(JSON.parse(readFileSync(path.join(data, 'hidden-agents.json'), 'utf8')), ['claude-A'])
  assert.equal((await say(c.id, 'go')).status, 'done')
  await api('PUT', 'agents/claude-A/hidden', { hidden: 'yes' }, [400])
  await api('PUT', 'agents/nope/hidden', { hidden: true }, [404])
  assert.equal((await api<Agent>('PUT', 'agents/claude-A/hidden', { hidden: false })).hidden, false)
})

test('custom agents: CRUD, transcript, terminal noise', async () => {
  const command = path.join(fixtures, 'fake-generic.mjs')
  for (const bad of [{ name: '', command: 'x', args: [] }, { name: 'x', command: './x', args: [] }, { name: 'x', command: 'x', args: 'y' },
    { name: 'x', command: 'x', args: ['{model}'] }, { name: 'x', command: 'x', args: [], env: { 'A=B': '1' } }]) await api('POST', 'agents', bad, [400])
  const agent = await api<Agent>('POST', 'agents', { name: 'Mine', command, args: ['--m={model}', '{prompt}'], models: ['m1'] })
  assert.ok(agent.custom && agent.available && agent.kind === 'generic' && agent.defaultModel === 'm1')

  const c = await start(agent.id)
  const first = JSON.parse(texts(await say(c.id, '-v; echo $HOME {model}'))[0])
  assert.deepEqual(first, { args: ['--m=m1', ' -v; echo $HOME {model}'], stdin: '' })
  const second = JSON.parse(texts(await say(c.id, 'next'))[0])
  assert.match(second.args[1], /User: -v; echo[\s\S]*Assistant: [\s\S]*next$/)
  assert.equal((await read(c.id)).resumeCommand, '')

  await api('PUT', `agents/${agent.id}`, { name: 'Mine', command, args: [] })
  const viaStdin = await start(agent.id)
  assert.equal(JSON.parse(texts(await say(viaStdin.id, 'hello'))[0]).stdin, 'hello')
  await api('PUT', `agents/${agent.id}`, { name: 'Mine', command, args: ['noise'] })
  const live = follow(viaStdin.id)
  await until(() => live.events.length, 'the snapshot')
  assert.deepEqual(texts(await say(viaStdin.id, 'x')), ['Red ok\nload 100%\nend'])
  await until(() => live.state().messages.at(-1)?.status === 'done', 'live state')
  assert.deepEqual(texts(live.state().messages.at(-1)!), ['Red ok\nload 100%\nend'])
  live.close()
  await api('PUT', `agents/${agent.id}`, { name: 'Mine', command, args: ['broken'] })
  assert.match(texts(await say(viaStdin.id, 'x'), 'error')[0], /Mine exited with code 2\.\n\nno such model/)

  await api('PUT', 'agents/codex', { name: 'x', command: 'x', args: [] }, [403])
  await api('DELETE', `agents/${agent.id}`)
  await api('DELETE', `agents/${agent.id}`, undefined, [404])
  await api('POST', `conversations/${c.id}/messages`, { text: 'x' }, [404])
})

test('chats: validation, rename, delete while running, folders', async () => {
  await api('POST', 'conversations', { agentId: 'claude-default', cwd: path.join(root, 'nope') }, [400])
  await api('POST', 'conversations', { agentId: 'claude-default', cwd: 'relative' }, [400])
  await api('POST', 'conversations', { agentId: 'claude-default', cwd: work, model: '--evil' }, [400])
  assert.equal((await start('claude-default', { cwd: '~' })).cwd, home)
  const c = await start('claude-default')
  assert.equal((await api('PATCH', `conversations/${c.id}`, { title: ' My name ' })).title, 'My name')
  await api('POST', `conversations/${c.id}/messages`, { text: ' ' }, [400])
  await api('POST', `conversations/${c.id}/messages`, { text: 'hang' })
  assert.equal((await read(c.id)).title, 'My name')
  await api('DELETE', `conversations/${c.id}`)
  await api('GET', `conversations/${c.id}`, undefined, [404])
  await new Promise((r) => setTimeout(r, 1100)) // longer than the save interval
  assert.ok(!readdirSync(path.join(data, 'conversations')).some((f) => f.startsWith(c.id)))

  const listing = await api('GET', `directories?path=${encodeURIComponent(root)}`)
  assert.equal(listing.parent, path.dirname(root))
  assert.deepEqual(listing.directories.map((d: any) => d.name), ['bin', 'data', 'dist', 'home', "it's work"])
  assert.equal((await api('GET', 'directories')).path, home)
})

test('the real entry point: prints its address, reports a busy port, stops children and saves on SIGTERM', async () => {
  const entry = fileURLToPath(new URL('../server/index.ts', import.meta.url))
  const own = path.join(root, 'own-data')
  const run = (p: number) => spawn(process.execPath, [entry], { env: { ...process.env, PORT: String(p), AGENT_UI_HOME: own }, stdio: ['ignore', 'pipe', 'pipe'] })
  const busy = run(port)
  let err = ''
  busy.stderr.on('data', (d) => { err += d })
  assert.equal(await new Promise((r) => busy.on('close', r)), 1)
  assert.match(err, /already in use/)

  const child = run(0)
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  const mainPort = port
  try {
    port = Number(await until(() => /http:\/\/localhost:(\d+)/.exec(out)?.[1], 'the address'))
    const c = await start('claude-default')
    await api('POST', `conversations/${c.id}/messages`, { text: 'hang' })
    const pids = (await until(async () => texts((await read(c.id)).messages.at(-1)!)[0], 'the pids')).split(' ').slice(1).map(Number)
    const exited = new Promise((r) => child.on('exit', r))
    child.kill('SIGTERM')
    assert.equal(await exited, 0)
    await until(() => !pids.some(alive), 'children to end')
    const saved = JSON.parse(readFileSync(path.join(own, 'conversations', `${c.id}.json`), 'utf8'))
    assert.equal(saved.messages.at(-1).status, 'stopped')
  } finally {
    port = mainPort
    child.kill('SIGKILL')
  }
})
