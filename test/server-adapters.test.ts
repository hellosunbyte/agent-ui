import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Message } from '../shared/types.ts'
import { withTranscript } from '../server/adapters/generic.ts'
import { TerminalText, plainText } from '../server/adapters/terminal-text.ts'
import { capOutput, jsonLines } from '../server/adapters/util.ts'
import { shellQuote } from '../server/env.ts'

test('terminal output becomes plain text wherever the chunks are cut', () => {
  const raw = 'a\x1b[1;31mred\x1b[0m\x1b]8;;http://x\x1b\\link\x1b]8;;\x07\r\n10%\r50%\r100%\r\n\x1b[?25l⠋\x1b[2K\x1b[1G⠙\r\x1b[Kfini\b\bx 😀\x1b(B\n'
  const expected = 'aredlink\n100%\nfix 😀\n'
  assert.equal(plainText(raw), expected)
  for (let cut = 0; cut <= raw.length; cut++) {
    const t = new TerminalText()
    t.feed(raw.slice(0, cut))
    t.feed(raw.slice(cut))
    assert.equal(t.text, expected, `cut at ${cut}`)
  }
})

test('json lines survive any chunking and ignore junk', () => {
  const raw = '{"a":1}\njunk\n\n[1]\n{"b":"é"}'
  for (let size = 1; size < raw.length; size++) {
    const seen: unknown[] = []
    const lines = jsonLines((v) => seen.push(v))
    for (let i = 0; i < raw.length; i += size) lines.push(raw.slice(i, i + size))
    lines.end()
    assert.deepEqual(seen, [{ a: 1 }, { b: 'é' }])
  }
})

test('the transcript keeps the most recent messages within its limit', () => {
  const message = (role: Message['role'], text: string): Message =>
    ({ id: text, role, createdAt: 0, status: 'done', parts: [{ type: 'reasoning', id: 'r', text: 'SECRET' }, { type: 'text', id: 't', text }] })
  assert.equal(withTranscript('hi', []), 'hi')
  const some = withTranscript('third', [message('user', 'first'), message('assistant', 'second')])
  assert.match(some, /User: first\n\nAssistant: second[\s\S]*third$/)
  assert.doesNotMatch(some, /SECRET/)
  const long = withTranscript('new', [message('user', 'OLDEST'), message('assistant', `${'x'.repeat(5000)}END`), message('user', 'recent')], 1000)
  assert.doesNotMatch(long, /OLDEST/)
  assert.match(long, /…x+END\n\nUser: recent/)
  assert.ok(long.length < 1200)
})

test('shell quoting and output limit', () => {
  assert.equal(shellQuote("/a b/it's $HOME"), "'/a b/it'\\''s $HOME'")
  assert.ok(capOutput('y'.repeat(200_000)).length < 101_000)
})
