import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { zstdCompressSync } from 'node:zlib'
import { listSessions, loadSession } from '../server/history/index.ts'
import type { Agent, Message, ToolPart } from '../shared/types.ts'

let base: string
let root: string
let clock = 0
before(async () => { base = await mkdtemp(path.join(os.tmpdir(), 'agent-ui-history-')) })
after(() => rm(base, { recursive: true, force: true }))
beforeEach(async () => { root = await mkdtemp(path.join(base, 'case-')) })

const agent = (kind: Agent['kind']): Agent => ({
  id: `my-${kind}`, name: kind, kind, command: kind, args: [], env: { CLAUDE_CONFIG_DIR: root, CODEX_HOME: root },
  models: [], defaultModel: '', permissionModes: [], available: true, custom: false, hasHistory: true, hidden: false,
})
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const toLines = (rows: (object | string)[]) => rows.map((row) => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n') + '\n'

async function put(file: string, data: string | Buffer, age = 0) {
  const target = path.join(root, file)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, data)
  const time = 1_800_000_000 - age
  await utimes(target, time, time)
}
/** user/assistant text of each message, tools as [name: title -> output] */
const outline = (messages: Message[] | undefined) => (messages ?? []).map((message) => `${message.role}: ` + message.parts.map((part) => {
  if (part.type === 'tool') return `[${part.name}: ${part.title} -> ${part.output}]`
  return part.type === 'permission' || part.type === 'image' || part.type === 'file' ? '?' : part.type === 'text' ? part.text : `(${part.type} ${part.text})`
}).join(' | '))

// ---- Claude ----

const row = (type: string, uuid: string, parentUuid: string | null, extra: object = {}) => ({
  type, uuid, parentUuid, isSidechain: false, cwd: '/work/app', timestamp: new Date(1_800_000_000_000 + clock++ * 1000).toISOString(), ...extra,
})
const user = (uuid: string, parent: string | null, content: unknown, extra: object = {}) => row('user', uuid, parent, { message: { role: 'user', content }, ...extra })
const bot = (uuid: string, parent: string | null, messageId: string, block: object, extra: object = {}) =>
  row('assistant', uuid, parent, { message: { id: messageId, role: 'assistant', model: 'm', content: [block] }, ...extra })
const say = (text: string) => ({ type: 'text', text })
const use = (toolId: string, name: string, input: object) => ({ type: 'tool_use', id: toolId, name, input })
const result = (toolId: string, content: unknown) => [{ type: 'tool_result', tool_use_id: toolId, content }]
const putClaude = (n: number, rows: (object | string)[], age = 0, folder = '-work-app') => put(`projects/${folder}/${id(n)}.jsonl`, toLines(rows), age)

test('claude: listing order, titles, folder and what is left out', async () => {
  await putClaude(1, [user('a', null, 'first   prompt\nhere'), bot('b', 'a', 'm', say('hi'))], 50)
  await putClaude(2, [user('a', null, 'x'), { type: 'ai-title', aiTitle: 'Old' }, { type: 'ai-title', aiTitle: 'Generated' }], 40)
  await putClaude(3, [user('a', null, 'x'), { type: 'custom-title', customTitle: 'Mine' }, { type: 'ai-title', aiTitle: 'Generated' }], 30)
  await putClaude(4, [{ type: 'summary', summary: 'Summed up', leafUuid: 'a' }, user('a', null, 'x', { cwd: '/elsewhere' }), user('b', 'a', 'y')], 20)
  await putClaude(5, [user('a', null, '<command-name>/clear</command-name><command-args></command-args>'), user('b', 'a', '<local-command-stdout>ok</local-command-stdout>')])
  await putClaude(6, [user('a', null, 'meta', { isMeta: true }), user('b', null, 'side', { isSidechain: true }), '{broken'])
  await put(`projects/-work-app/${id(1)}/subagents/${id(7)}.jsonl`, toLines([user('a', null, 'sub')]))
  await put('projects/-work-app/notes.jsonl', toLines([user('a', null, 'x')]))
  const list = await listSessions(agent('claude'))
  assert.deepEqual(list.map((s) => [s.sessionId, s.title, s.cwd]), [
    [id(4), 'Summed up', '/work/app'], [id(3), 'Mine', '/work/app'], [id(2), 'Generated', '/work/app'], [id(1), 'first prompt here', '/work/app'],
  ])
  assert.equal(list[0].agentId, 'my-claude')
  assert.equal(list[0].updatedAt, (1_800_000_000 - 20) * 1000)
  assert.ok(!('conversationId' in list[0]))
  for (const session of list) assert.equal((await loadSession(agent('claude'), session.sessionId))?.title, session.title)
})

test('claude: at most 200, and changed files are read again', async () => {
  await Promise.all(Array.from({ length: 205 }, (_, n) => putClaude(n, [user('a', null, `prompt ${n}`)], n)))
  assert.equal((await listSessions(agent('claude'))).length, 200)
  await putClaude(0, [user('a', null, 'a different prompt')])
  assert.equal((await listSessions(agent('claude')))[0].title, 'a different prompt')
})

test('claude: large files, with the prompt and the title outside the first read', async () => {
  const filler = Array.from({ length: 40 }, () => ({ type: 'attachment', pad: 'x'.repeat(10_000) }))
  await putClaude(1, [{ type: 'attachment', pad: 'é'.repeat(90_000) }, user('a', null, 'late prompt'), ...filler, { type: 'ai-title', aiTitle: 'At the end' }])
  await putClaude(2, [...filler, user('a', null, 'very late'), ...filler], 5)
  assert.deepEqual((await listSessions(agent('claude'))).map((s) => s.title), ['At the end', 'very late'])
})

test('claude: one reply per turn, tools paired, broken lines skipped', async () => {
  await putClaude(1, [
    user('u1', null, 'go'),
    bot('a1', 'u1', 'm1', { type: 'thinking', thinking: '' }),
    bot('a2', 'a1', 'm1', { type: 'thinking', thinking: 'hmm' }),
    bot('a3', 'a2', 'm1', say('on it')),
    bot('a4', 'a3', 'm1', use('t1', 'Bash', { command: 'ls\n-la', description: 'List' })),
    '{"type":"assistant","uuid":"zz', '', '[1]', 'null',
    bot('a5', 'a4', 'm1', use('t2', 'Read', { file_path: '/work/a.ts' })),
    user('r1', 'a4', result('t1', 'files')),
    user('r2', 'a5', result('t2', [say('x'.repeat(30_000)), { type: 'image', source: {} }])),
    // Goes on from the first result: the second call is a sibling.
    bot('a6', 'r1', 'm2', use('t3', 'Agent', { description: 'Look around', prompt: 'long' })),
    bot('a7', 'a6', 'm2', say('line\u2028separator')),
    bot('a8', 'a7', 'm3', say('Overloaded'), { isApiErrorMessage: true }),
    user('u2', 'a8', [say('and'), say('this')]),
  ])
  const session = await loadSession(agent('claude'), id(1))
  const [first, reply, last] = session!.messages
  assert.equal(session!.messages.length, 3)
  assert.deepEqual([first, last].map((m) => m.parts), [
    [{ type: 'text', id: 'u1:0', text: 'go' }], [{ type: 'text', id: 'u2:0', text: 'and\n\nthis' }],
  ])
  assert.deepEqual(reply.parts.map((p) => p.type), ['reasoning', 'text', 'tool', 'tool', 'tool', 'text', 'error'])
  const tools = reply.parts.filter((p): p is ToolPart => p.type === 'tool')
  assert.deepEqual(tools.map((t) => [t.id, t.title, t.status]), [['t1', 'ls -la', 'done'], ['t2', '/work/a.ts', 'done'], ['t3', 'Look around', 'done']])
  assert.equal(tools[0].output, 'files')
  assert.match(tools[1].output, /^x{20000}\n\n\[Output truncated: 10008 more characters\]$/)
  assert.equal(tools[2].output, '')
  assert.ok(session!.messages.every((m) => m.status === 'done' && m.createdAt >= 1_800_000_000_000))
})

test('claude: wrappers are not user messages', async () => {
  const texts = [
    '<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>src now</command-args>',
    '<local-command-stdout>out</local-command-stdout>',
    '<system-reminder>secret</system-reminder>',
    '<system-reminder>one</system-reminder>\nreal text\n<system-reminder>two</system-reminder>',
    '[Request interrupted by user for tool use]',
    '<task-notification>done</task-notification>',
    '<bash-input>git status</bash-input>',
    '<bash-stdout>clean</bash-stdout><bash-stderr></bash-stderr>',
    '<pasted_content id="1">\npasted\n</pasted_content id="1">\nlook at <div>this</div>',
  ]
  const rows: object[] = texts.map((text, i) => user(`u${i}`, i ? `u${i - 1}` : null, text))
  rows.push(
    user('n', 'u8', 'job finished', { origin: { kind: 'task-notification' } }),
    row('attachment', 'q', 'n', { attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'typed meanwhile', origin: { kind: 'human' } } }),
    row('attachment', 'q2', 'q', { attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: 'nope' } }),
    user('img', 'q2', [{ type: 'image', source: {} }]),
    bot('end', 'img', 'm', say('ok')),
  )
  await putClaude(1, rows)
  assert.deepEqual(outline((await loadSession(agent('claude'), id(1)))?.messages), [
    'user: /review src now', 'user: real text', 'user: ! git status', 'user: pasted\nlook at <div>this</div>', 'user: typed meanwhile', 'user: [Image]', 'assistant: ok',
  ])
})

test('claude: only the active branch after a rewind', async () => {
  await putClaude(1, [
    user('u1', null, 'one'), bot('a1', 'u1', 'm1', say('1')),
    user('u2', 'a1', 'abandoned'), bot('a2', 'u2', 'm2', say('gone')),
    user('u3', 'a1', 'instead'), bot('a3', 'u3', 'm3', say('3')),
    user('side', 'u2', 'subagent', { isSidechain: true }),
  ])
  assert.deepEqual(outline((await loadSession(agent('claude'), id(1)))?.messages), ['user: one', 'assistant: 1', 'user: instead', 'assistant: 3'])
})

test('claude: broken chain falls back to file order', async () => {
  await putClaude(1, [
    user('u1', null, 'one'), bot('a1', 'u1', 'm1', say('1')), user('u2', 'missing', 'two'), bot('a2', 'u2', 'm2', say('2')),
  ])
  assert.deepEqual(outline((await loadSession(agent('claude'), id(1)))?.messages), ['user: one', 'assistant: 1', 'user: two', 'assistant: 2'])
})

test('claude: compaction keeps the earlier history and hides the summary', async () => {
  for (const [n, logicalParentUuid] of [[1, 'a1'], [2, 'unknown'], [3, undefined]] as const) {
    await putClaude(n, [
      user('u1', null, 'one'), bot('a1', 'u1', 'm1', say('1')),
      row('system', 'c', null, { subtype: 'compact_boundary', logicalParentUuid, content: 'Conversation compacted' }),
      user('s', 'c', 'This session is being continued', { isCompactSummary: true }),
      user('u2', 's', 'two'), bot('a2', 'u2', 'm2', say('2')),
    ])
    assert.deepEqual(outline((await loadSession(agent('claude'), id(n)))?.messages), ['user: one', 'assistant: 1', 'user: two', 'assistant: 2'])
  }
})

// ---- Codex ----

const rollout = (n: number, segment?: number) => `sessions/2026/01/02/rollout-2026-01-02T03-04-05-${id(n)}${segment ? `_${id(segment)}` : ''}.jsonl`
const cx = (type: string, payload: object, extra: object = {}) => ({ timestamp: '2026-01-02T03:04:05.000Z', type, payload, ...extra })
const meta = (n: number, extra: object = {}) => cx('session_meta', { id: id(n), cwd: '/work/cx', source: 'cli', ...extra })
const raw = (role: string, text: string) => cx('response_item', { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] })
const event = (payload: object) => cx('event_msg', payload)
const item = (value: object) => event({ type: 'item_completed', item: value })
const start = () => event({ type: 'task_started' })
const prompt = (text: string) => item({ type: 'UserMessage', id: 'x', content: [{ type: 'text', text }] })
const answer = (text: string) => item({ type: 'AgentMessage', id: 'x', content: [{ type: 'Text', text }] })
const context = [raw('user', '# AGENTS.md instructions for /work'), raw('user', '<environment_context>\n<cwd>/work/env</cwd>\n</environment_context>')]

test('codex: listing, titles, sub-agents, compressed files', async () => {
  await put('session_index.jsonl', toLines([{ id: id(1), thread_name: 'Old' }, '{bad', { id: id(1), thread_name: 'Named' }]))
  await put(rollout(1), toLines([meta(1), start(), ...context, raw('user', 'hey'), prompt('hey')]), 10)
  await put(`${rollout(2)}.zst`, zstdCompressSync(Buffer.from(toLines([meta(2), start(), ...context, prompt('compressed one'), answer('yes')]))), 20)
  await put(rollout(3), toLines([meta(3, { source: { subagent: { thread_spawn: {} } } }), prompt('sub')]))
  await put(rollout(4), toLines([meta(4), ...context]))
  await put(`${rollout(5)}.zst`, 'not zstd at all')
  assert.deepEqual((await listSessions(agent('codex'))).map((s) => [s.sessionId, s.title, s.cwd]), [
    [id(1), 'Named', '/work/cx'], [id(2), 'compressed one', '/work/cx'],
  ])
  assert.equal((await loadSession(agent('codex'), id(1)))?.title, 'Named')
  assert.deepEqual(outline((await loadSession(agent('codex'), id(2)))?.messages), ['user: compressed one', 'assistant: yes'])
})

test('codex: no duplicates and no injected context', async () => {
  await put(rollout(1), toLines([
    meta(1), start(), ...context, raw('user', 'hey'), raw('user', '<something_new>injected</something_new>'),
    prompt('# Context from my IDE setup:\n\n## Open tabs:\n- a.ts\n\n## My request for Codex:\nhey'),
    cx('response_item', { type: 'reasoning', summary: [] }),
    cx('response_item', { type: 'custom_tool_call', call_id: 'c1', name: 'exec', input: 'await run("ls")' }),
    item({ type: 'CommandExecution', id: 'e1', command: ['/bin/zsh', '-lc', 'ls'], aggregated_output: 'a.ts' }),
    cx('response_item', { type: 'custom_tool_call_output', call_id: 'c1', output: [{ type: 'input_text', text: 'a.ts' }] }),
    cx('response_item', { type: 'function_call', call_id: 'c2', name: 'mcp__x__find', arguments: '{"query":"q"}' }),
    item({ type: 'McpToolCall', id: 'c2', server: 'x', tool: 'find', arguments: { query: 'q' }, result: { content: [{ type: 'text', text: 'found' }] } }),
    cx('response_item', { type: 'function_call_output', call_id: 'c2', output: 'found' }),
    item({ type: 'FileChange', id: 'c3', changes: { '/work/b.ts': {} }, stdout: 'ok' }),
    item({ type: 'WebSearch', id: 'w', query: 'news' }), cx('response_item', { type: 'web_search_call', action: { query: 'news' } }),
    raw('assistant', 'done'), answer('done'),
    // A later turn written by an older version.
    start(), raw('user', 'more'), event({ type: 'user_message', message: 'more' }), raw('assistant', 'sure'), event({ type: 'agent_message', message: 'sure' }),
  ]))
  assert.deepEqual(outline((await loadSession(agent('codex'), id(1)))?.messages), [
    'user: hey', 'assistant: [shell: ls -> a.ts] | [x.find: q -> found] | [apply_patch: /work/b.ts -> ok] | [web_search: news -> ] | done', 'user: more', 'assistant: sure',
  ])
})

test('codex: old formats without events', async () => {
  await put(rollout(1), toLines([
    { id: id(1), timestamp: '2025-05-01T00:00:00Z', instructions: null },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>\n<cwd>/work/env</cwd>\n</environment_context>' }] },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'old prompt' }] },
    { type: 'function_call', call_id: 'c', name: 'shell', arguments: '{"command":["bash","-lc","pwd"]}' },
    { type: 'function_call_output', call_id: 'c', output: '{"output":"/work","metadata":{"exit_code":0}}' },
    { type: 'custom_tool_call', call_id: 'd', name: 'apply_patch', input: '*** Begin Patch' },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'old answer' }] },
  ]))
  const session = await loadSession(agent('codex'), id(1))
  assert.equal(session?.cwd, '/work/env')
  assert.deepEqual(outline(session?.messages), ['user: old prompt', 'assistant: [shell: pwd -> /work] | [apply_patch: *** Begin Patch -> ] | old answer'])
  assert.deepEqual((await listSessions(agent('codex'))).map((s) => [s.title, s.cwd]), [['old prompt', '/work/env']])
})

test('codex: going back, by event and by continuing in a new file', async () => {
  await put(rollout(1), toLines([
    meta(1), start(), prompt('one'), answer('1'), start(), raw('user', 'two'), prompt('two'), answer('2'),
    event({ type: 'thread_rolled_back', num_turns: 1 }), start(), prompt('three'), answer('3'),
  ]))
  assert.deepEqual(outline((await loadSession(agent('codex'), id(1)))?.messages), ['user: one', 'assistant: 1', 'user: three', 'assistant: 3'])

  const numbered = (from: number, rows: object[]) => toLines(rows.map((value, i) => ({ ...value, ordinal: from + i })))
  await put(rollout(2), numbered(0, [meta(2), prompt('A'), answer('a'), prompt('B'), answer('b')]), 30)
  const segment = (thread_id: string, end_ordinal_exclusive: number) => meta(2, { history_base: { thread_id, end_ordinal_exclusive } })
  await put(rollout(2, 3), numbered(3, [segment(id(2), 3), prompt('C'), answer('c'), prompt('D')]), 20)
  await put(rollout(2, 4), numbered(6, [segment(id(3), 6), prompt('E')]), 5)
  assert.deepEqual(outline((await loadSession(agent('codex'), id(2)))?.messages), ['user: A', 'assistant: a', 'user: C', 'assistant: c', 'user: E'])
  const listed = (await listSessions(agent('codex'))).filter((s) => s.sessionId === id(2))
  assert.deepEqual(listed.map((s) => [s.title, s.updatedAt]), [['A', (1_800_000_000 - 5) * 1000]])
})

// ---- both ----

test('missing folders, unknown and unsafe ids', async () => {
  await put('secret.jsonl', toLines([user('a', null, 'secret')]))
  await mkdir(path.join(root, 'projects/p'), { recursive: true })
  for (const kind of ['claude', 'codex', 'generic'] as const) {
    assert.deepEqual(await listSessions(agent(kind)), [])
    for (const bad of [id(9), '../../secret', '', '..', `${id(1)}/../x`, `${id(1)}\n`]) assert.equal(await loadSession(agent(kind), bad), null)
  }
  root = path.join(root, 'nowhere')
  assert.deepEqual(await listSessions(agent('claude')), [])
  assert.equal(await loadSession(agent('claude'), id(1)), null)
})
