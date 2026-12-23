import { parseHeaders, parseMcpJson } from '../src/lib/mcp.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Agent, Conversation, Message, Part, ServerEvent } from '../shared/types.ts'
import { agentLook, effortOptions, modelOptions, startEffort, startMode, startModel } from '../src/lib/agents.ts'
import { formatEnv, joinArgs, parseEnv, splitArgs } from '../src/lib/args.ts'
import { readyToSay, sentences, toSpeech } from '../src/lib/speech.ts'
import { groupByDate, resetText, timeAgo } from '../src/lib/dates.ts'
import { diffLines, parsePatch } from '../src/lib/diff.ts'
import { groupParts, splitMarkdown, textOf } from '../src/lib/parts.ts'
import { coalesce, reduce } from '../src/lib/reduce.ts'
import { describeInput, revealHidden, toolLabel } from '../src/lib/tools.ts'

const message = (id: string, parts: Part[] = [], role: Message['role'] = 'assistant'): Message =>
  ({ id, role, parts, createdAt: 0, status: 'streaming' })
const conversation = (messages: Message[] = []): Conversation => ({
  id: 'c', title: 'T', agentId: 'a', model: '', effort: '', tokens: null, permissionMode: 'ask', workspace: false, cwd: '/', createdAt: 0, updatedAt: 0,
  running: true, waiting: false, sessionId: '', resumeCommand: '', messages,
})
const text = (id: string, t: string): Part => ({ type: 'text', id, text: t })
const tool = (id: string, status: 'running' | 'done' | 'error' = 'done'): Part =>
  ({ type: 'tool', id, name: 'Read', title: '', input: {}, output: '', status })
const delta = (partId: string, t: string, messageId = 'm'): ServerEvent => ({ type: 'part.delta', messageId, partId, text: t })

test('reduce: a turn from start to end', () => {
  const events: ServerEvent[] = [
    { type: 'snapshot', conversation: conversation([message('u', [text('p', 'hi')], 'user')]) },
    { type: 'message.added', message: message('m') },
    { type: 'part.upsert', messageId: 'm', part: text('t', 'He') },
    delta('t', 'llo'),
    { type: 'part.upsert', messageId: 'm', part: tool('x', 'running') },
    { type: 'part.upsert', messageId: 'm', part: tool('x') },
    { type: 'message.status', messageId: 'm', status: 'done' },
  ]
  const c = events.reduce(reduce, null as Conversation | null)!
  assert.equal(c.messages.length, 2)
  assert.deepEqual(c.messages[1].parts, [text('t', 'Hello'), tool('x')])
  assert.equal(c.messages[1].status, 'done')
})

test('reduce: a snapshot replaces everything, a repeated message is not doubled', () => {
  const before = conversation([message('old')])
  const after = conversation([message('m', [text('t', 'x')])])
  assert.equal(reduce(before, { type: 'snapshot', conversation: after }), after)
  assert.equal(reduce(after, { type: 'message.added', message: message('m') })!.messages.length, 1)
})

test('reduce: ignores what it does not know, and events before the snapshot', () => {
  const c = conversation([message('m', [tool('x')])])
  assert.equal(reduce(c, delta('nope', 'a')), c)
  assert.equal(reduce(c, delta('x', 'a')), c)
  assert.equal(reduce(c, delta('t', 'a', 'nope')), c)
  assert.equal(reduce(c, { type: 'part.upsert', messageId: 'nope', part: tool('y') }), c)
  assert.equal(reduce(c, { type: 'future' } as unknown as ServerEvent), c)
  assert.equal(reduce(null, delta('t', 'a')), null)
})

test('reduce: does not mutate, and keeps the identity of untouched parts', () => {
  const c = conversation([message('a', [text('1', 'x')]), message('m', [text('1', 'x'), text('2', 'y')])])
  const copy = structuredClone(c)
  const next = reduce(c, delta('2', '!'))!
  assert.deepEqual(c, copy)
  assert.equal(next.messages[0], c.messages[0])
  assert.equal(next.messages[1].parts[0], c.messages[1].parts[0])
  assert.notEqual(next.messages[1], c.messages[1])
})

test('reduce: conversation.updated keeps the messages, and only applies to its own chat', () => {
  const c = conversation([message('m')])
  const { messages: _, ...summary } = c
  const next = reduce(c, { type: 'conversation.updated', summary: { ...summary, title: 'New', running: false } })!
  assert.equal(next.title, 'New')
  assert.equal(next.messages, c.messages)
  assert.equal(reduce(c, { type: 'conversation.updated', summary: { ...summary, id: 'other' } }), c)
})

test('coalesce joins neighbouring deltas and changes nothing in the result', () => {
  const events = [delta('t', 'a'), delta('t', 'b'), delta('u', 'c'), delta('t', 'd'), delta('t', 'e', 'other')]
  assert.deepEqual(coalesce(events), [delta('t', 'ab'), delta('u', 'c'), delta('t', 'd'), delta('t', 'e', 'other')])
  const c = conversation([message('m', [text('t', ''), text('u', '')])])
  assert.deepEqual(coalesce(events).reduce(reduce, c), events.reduce(reduce, c))
})

test('splitArgs', () => {
  const cases: [string, string[]][] = [
    ['', []],
    ['  run   {model}  {prompt} ', ['run', '{model}', '{prompt}']],
    [`-c "two words" 'and "these"'`, ['-c', 'two words', 'and "these"']],
    ['--x="a b"c', ['--x=a bc']],
    ['"" a', ['', 'a']],
    ['a\\ b "q\\"q" \'\\n\'', ['a b', 'q"q', '\\n']],
  ]
  for (const [line, args] of cases) assert.deepEqual(splitArgs(line), args, line)
  assert.throws(() => splitArgs('say "hi'), /double quote/)
  assert.throws(() => splitArgs("it's"), /single quote/)
})

test('joinArgs is undone by splitArgs', () => {
  const args = ['plain', '', 'two words', `it's`, 'say "hi"', 'C:\\dir', '{prompt}']
  assert.deepEqual(splitArgs(joinArgs(args)), args)
})

test('environment variables', () => {
  assert.deepEqual(parseEnv('A=1\n\n B_2 = x=y \n'), { A: '1', B_2: 'x=y' })
  assert.equal(formatEnv({ A: '1', B: '2' }), 'A=1\nB=2')
  for (const bad of ['A', '=1', '1A=2', 'a b=2']) assert.throws(() => parseEnv(bad), /NAME=value/)
})

test('groupByDate goes by calendar days and sorts newest first', () => {
  const now = new Date(2026, 2, 10, 9).getTime()
  const at = (d: number, h: number) => ({ updatedAt: new Date(2026, 2, d, h).getTime() })
  const items = [at(2, 23), at(10, 0), at(9, 23), at(9, 0), at(8, 23), at(3, 0), at(10, 8)]
  assert.deepEqual(groupByDate(items, now).map((g) => [g.label, g.items.map((i) => new Date(i.updatedAt).getDate())]), [
    ['Today', [10, 10]], ['Yesterday', [9, 9]], ['Previous 7 days', [8, 3]], ['Older', [2]],
  ])
  assert.deepEqual(groupByDate([], now), [])
  assert.equal(groupByDate([{ updatedAt: now + 90_000_000 }], now)[0].label, 'Today')
})

test('timeAgo', () => {
  const now = Date.now()
  const min = 60_000
  for (const [ago, expected] of [[0, 'just now'], [5 * min, '5 min ago'], [60 * min, '1 hour ago'], [26 * 60 * min, '1 day ago'], [3 * 1440 * min, '3 days ago']] as const) {
    assert.equal(timeAgo(now - ago, now), expected)
  }
})

test('diffLines', () => {
  const show = (a: string, b: string) => diffLines(a, b).map((l) => ({ add: '+', del: '-', same: ' ', info: '@' })[l.kind] + l.text)
  assert.deepEqual(show('a\nb\nc', 'a\nX\nc'), [' a', '-b', '+X', ' c'])
  assert.deepEqual(show('', 'a\nb\n'), ['+a', '+b'])
  assert.deepEqual(show('a\nb', 'a\nn\nb'), [' a', '+n', ' b'])
  assert.deepEqual(show('a\na', 'a'), [' a', '-a'])
  const big = (c: string) => Array.from({ length: 2000 }, (_, i) => c + i).join('\n')
  assert.equal(diffLines(big('a'), big('b')).length, 4000)
  assert.deepEqual(parsePatch('@@ -1 +1 @@\n-a\n+b\n c').map((l) => l.kind), ['info', 'del', 'add', 'same'])
})

test('describeInput shows edits as diffs and never drops a field', () => {
  const edit = describeInput({ file_path: '/x', old_string: 'a', new_string: 'b', replace_all: true })
  assert.equal(edit.file, '/x')
  assert.deepEqual(edit.diffs[0].lines.map((l) => l.kind), ['del', 'add'])
  assert.deepEqual(edit.rest, [['replace_all', 'true']])
  const bash = describeInput({ command: 'rm -rf x', dangerouslyDisableSandbox: true })
  assert.equal(bash.command, 'rm -rf x')
  assert.deepEqual(bash.rest, [['dangerouslyDisableSandbox', 'true']])
  assert.equal(describeInput({ command: ['bash', '-lc', "echo 'a b'"] }).command, `bash -lc 'echo '\\''a b'\\'''`)
  assert.equal(describeInput({ file_path: '/x', content: 'a\nb' }).diffs[0].lines.length, 2)
  assert.deepEqual(describeInput({ content: 'c' }).rest, [['content', 'c']])
  assert.equal(describeInput({ file_path: '/x', edits: [{ old_string: 'a', new_string: 'b' }] }).diffs.length, 1)
  assert.deepEqual(describeInput('raw').rest, [['', 'raw']])
  assert.deepEqual(describeInput(null).rest, [])
})

test('tool labels and hidden characters', () => {
  assert.equal(toolLabel('Bash'), 'Run command')
  assert.equal(toolLabel('command_execution'), 'Run command')
  assert.equal(toolLabel('mcp__github__list_issues'), 'github: list issues')
  assert.equal(revealHidden('a\u202eb\tc\n'), 'a\\u{202e}b\tc\n')
})

test('groupParts folds long runs of finished tools only', () => {
  const think: Part = { type: 'reasoning', id: 'r', text: 'hm' }
  const kinds = (parts: Part[]) => groupParts(parts).map((b) => (b.kind === 'tools' ? b.count : b.part.type))
  assert.deepEqual(kinds([tool('1'), tool('2'), tool('3')]), ['tool', 'tool', 'tool'])
  assert.deepEqual(kinds([text('t', 'x'), tool('1'), think, tool('2'), tool('3', 'error'), tool('4'), think, tool('5', 'running')]),
    ['text', 4, 'reasoning', 'tool'])
  assert.deepEqual(kinds([tool('1'), tool('2'), text('t', 'x'), tool('3'), tool('4')]), ['tool', 'tool', 'text', 'tool', 'tool'])
  const pending: Part = { type: 'permission', id: 'q', toolName: 'Bash', title: '', input: {}, canAlways: false, status: 'pending' }
  assert.deepEqual(kinds([tool('1'), tool('2'), pending, tool('3'), tool('4')]), ['tool', 'tool', 'permission', 'tool', 'tool'])
  assert.deepEqual(kinds([tool('1'), tool('2'), { ...pending, status: 'allowed' }, tool('3'), tool('4')]), [4])
  assert.equal(textOf([text('a', ' x '), think, text('b', ''), text('c', 'y')]), 'x\n\ny')
})

test('splitMarkdown keeps code, lists and definitions whole', () => {
  const code = '```js\na\n\nb\n```'
  assert.deepEqual(splitMarkdown(`One\n\n${code}\n\nTwo`).map((s) => s.trim()), ['One', code, 'Two'])
  assert.equal(splitMarkdown('- a\n\n- b\n\n  more\n- c').length, 1)
  assert.equal(splitMarkdown('1. a\n\n2. b').length, 1)
  assert.equal(splitMarkdown('See [x]\n\ntext\n\n[x]: http://a.b').length, 1)
  assert.equal(splitMarkdown('````\n```\n\nx\n````').length, 1)
  assert.deepEqual(splitMarkdown(' \n'), [])
})

test('when a limit resets', () => {
  assert.deepEqual([0, 5, 60 * 3 + 12].map((m) => resetText(m * 60_000, 0)), ['Has just reset', 'Resets in 5 min', 'Resets in 3 h 12 min'])
  assert.match(resetText(3 * 86_400_000, 0), /^Resets \S/)
})

test('agent choices', () => {
  const agent: Agent = {
    id: 'a', name: 'Claude Code', kind: 'claude', command: 'claude', args: [], env: {}, models: [{ id: 'm', label: 'M', efforts: [{ id: 'low', label: 'Low' }] }, { id: 'n', label: 'N', efforts: [] }], defaultModel: '',
    permissionModes: [{ id: 'full', label: 'Full', description: '' }, { id: 'ask', label: 'Ask', description: '' }],
    available: true, custom: false, hasHistory: true, hidden: false,
  }
  assert.deepEqual(modelOptions(agent, 'other').map((o) => o.id), ['', 'm', 'n', 'other'])
  assert.deepEqual(modelOptions({ ...agent, models: [] }, ''), [])
  assert.equal(startMode(agent), 'ask')
  assert.equal(startMode(agent, 'full'), 'full')
  assert.deepEqual([effortOptions(agent, 'm').map((o) => o.id), effortOptions(agent, 'n')], [['', 'low'], []])
  assert.deepEqual([startEffort(agent, 'm', 'low'), startEffort(agent, 'n', 'low'), startEffort(agent, 'm')], ['low', '', ''])
  assert.equal(startModel(agent, 'gone'), '')
  assert.equal(startModel(agent, 'm'), 'm')
  assert.equal(agentLook([agent], 'a')!.monogram, 'CC')
  assert.equal(agentLook([agent], 'x'), null)
})

test('replies as speech', () => {
  assert.equal(toSpeech('## Hi **you**\n- a [link](http://x.y) and `code`\n* *so* snake_case_name'), 'Hi you\na link and code\nso snake_case_name')
  assert.equal(toSpeech('Run:\n\n```sh\nrm -rf x\n```\n\nThen go.').replace(/\n+/g, '|'), 'Run:|The code is on the screen.|Then go.')
  assert.equal(toSpeech('A:\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nB').replace(/\n+/g, '|'), 'A:|The table is on the screen.|B')
  assert.deepEqual(sentences('One. Two!\n\n---\nThree'), ['One.', 'Two!', 'Three'])
  assert.ok(sentences('word '.repeat(200)).every((s) => s.length <= 220))
  // However a reply is cut while it streams in, the same things are said, each once.
  const text = 'First one. Version 1.5 is out.\n\n```js\nlet a = 1. \n\nb()\n```\n\nTable:\n\n| a | b |\n|---|---|\n| 1. x | 2 |\n\nThe end'
  const whole = sentences(toSpeech(text))
  for (let step = 1; step < 40; step++) {
    const said: string[] = []
    let from = 0
    for (let n = step; ; n += step) {
      const done = n >= text.length
      const now = text.slice(0, n).trim()
      const to = readyToSay(now, from, done)
      if (to > from) said.push(...sentences(toSpeech(now.slice(from, to))))
      from = Math.max(from, to)
      if (done) break
    }
    assert.deepEqual(said, whole, `step ${step}`)
  }
})

test('mcp: reads the JSON from setup instructions', () => {
  const base = { command: '', args: [], env: {}, url: '', headers: {}, enabled: true }
  assert.deepEqual(parseMcpJson('{"mcpServers":{"My server!":{"command":"npx","args":["-y","x",1],"env":{"N":5}},"web":{"type":"http","url":"https://a.b","headers":{"K":"v"}}}}'), [
    { ...base, name: 'My-server', command: 'npx', args: ['-y', 'x', '1'], env: { N: '5' } },
    { ...base, name: 'web', url: 'https://a.b', headers: { K: 'v' } }])
  assert.equal(parseMcpJson('"cut": {"command": "x"},')[0].name, 'cut')
  assert.equal(parseMcpJson('{"servers":{"vs":{"url":"https://a.b"}}}')[0].name, 'vs')
  for (const wrong of ['hello', '[]', '{}', '{"command":"x"}']) assert.throws(() => parseMcpJson(wrong))
  assert.deepEqual(parseHeaders('Authorization: Bearer a:b\n\nX: 1'), { Authorization: 'Bearer a:b', X: '1' })
  assert.throws(() => parseHeaders('nope'))
})
