#!/usr/bin/env node
// Stands in for `claude`. What it does depends on the prompt.
import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { createInterface } from 'node:readline'

const log = (value) => process.env.FAKE_LOG && appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(value)}\n`)
const args = process.argv.slice(2)
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(CLAUDE|AI_AGENT)/.test(k)))
log({ args, cwd: process.cwd(), env })

const session = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : 'aaaaaaaa-1111-4222-8333-444444444444'
const out = (value) => process.stdout.write(`${JSON.stringify(value)}\n`)
const event = (e) => out({ type: 'stream_event', event: e, session_id: session, parent_tool_use_id: null })
const full = (id, content, extra = {}) => out({ type: 'assistant', message: { id, role: 'assistant', content }, parent_tool_use_id: null, ...extra })
const toolResult = (id, content, is_error = false) => out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] }, parent_tool_use_id: null })
// The type key is deliberately not first.
const result = (extra = {}) => out({ duration_ms: 1, modelUsage: { a: { inputTokens: 1, cacheReadInputTokens: 20, cacheCreationInputTokens: 300, outputTokens: 5 }, b: { inputTokens: 1000, outputTokens: 2 } }, is_error: false, subtype: 'success', result: 'ignored', ...extra, type: 'result' })
const ask = (request) => out({ type: 'control_request', request_id: 'req-1', request: { subtype: 'can_use_tool', ...request } })

function stream() {
  event({ type: 'message_start', message: { id: 'm1' } })
  event({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } })
  event({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Hmm.' } })
  full('m1', [{ type: 'thinking', thinking: 'Hmm.' }])
  event({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } })
  // "é" and the emoji are split over two writes.
  const line = Buffer.from(`${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Caf\u00e9 \u{1F600} ' } }, parent_tool_use_id: null })}\nnot json\n{"type":"something_new"}\n`)
  const cut = line.indexOf(0xc3) + 1
  process.stdout.write(line.subarray(0, cut))
  setTimeout(() => {
    process.stdout.write(line.subarray(cut))
    event({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'time' } })
    full('m1', [{ type: 'text', text: 'Caf\u00e9 \u{1F600} time' }])
    event({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 't1', name: 'Bash', input: {} } })
    event({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"command":"ec' } })
    event({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: 'ho hi"}' } })
    full('m1', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'echo hi' } }])
    event({ type: 'content_block_stop', index: 2 })
    out({ type: 'assistant', parent_tool_use_id: 't1', message: { id: 'sub', content: [{ type: 'text', text: 'SUBAGENT' }] } })
    out({ type: 'stream_event', parent_tool_use_id: 't1', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'SUBAGENT' } } })
    toolResult('t1', [{ type: 'text', text: 'hi' }])
    full('m2', [{ type: 'text', text: 'No deltas here.' }])
    result()
  }, 30)
}

const actions = {
  stream,
  permission() {
    full('m1', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'touch x' } }])
    ask({
      tool_name: 'Bash', input: { command: 'touch x' }, tool_use_id: 't1',
      permission_suggestions: [
        { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'touch x' }], behavior: 'allow', destination: 'localSettings' },
        { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
      ],
    })
  },
  once() { ask({ tool_name: 'Bash', input: { command: 'rm x' }, permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] }) },
  question() { ask({ tool_name: 'AskUserQuestion', input: { questions: [{ question: 'Which?', header: 'Pick', multiSelect: false, options: [{ label: 'A', description: 'first' }, { label: 'B' }] }] } }) },
  cancel() {
    ask({ tool_name: 'Bash', input: { command: 'x' } })
    out({ type: 'control_cancel_request', request_id: 'req-1' })
    full('m1', [{ type: 'text', text: 'moved on' }])
    result()
  },
  hook() { out({ type: 'control_request', request_id: 'req-9', request: { subtype: 'hook_callback' } }) },
  error() {
    full('m1', [{ type: 'text', text: 'Not logged in' }], { error: 'authentication_failed' })
    result({ is_error: true, result: 'Not logged in' })
    process.exitCode = 1
  },
  gone() { result({ subtype: 'error_during_execution', is_error: true, result: undefined, errors: [`No conversation found with session ID: ${session}`] }) },
  crash() { process.stderr.write('\u001b[31mboom: bad thing\u001b[0m\n'); process.exit(3) },
  hang() {
    // A stubborn grandchild in its own process group, like the CLIs' own shell commands.
    const script = "process.on('SIGINT',()=>{});process.on('SIGTERM',()=>{});setInterval(()=>{},1000);console.log('up')"
    const same = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] })
    const own = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'], detached: true })
    let up = 0
    for (const c of [same, own]) c.stdout.once('data', () => { if (++up === 2) full('m1', [{ type: 'text', text: `pids ${process.pid} ${same.pid} ${own.pid}` }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'sleep 999' } }]) })
    if (args.includes('sonnet')) process.on('SIGINT', () => {})
    else process.on('SIGINT', () => process.exit(130))
  },
}

createInterface({ input: process.stdin }).on('line', (text) => {
  const line = JSON.parse(text)
  log({ stdin: line })
  if (line.type === 'user') {
    out({ type: 'system', subtype: 'init', session_id: session })
    const { content } = line.message
    const prompt = typeof content === 'string' ? content : content.find((b) => b.type === 'text')?.text ?? ''
    const files = /^write (\{.*\})/.exec(prompt)?.[1]
    if (files) {
      for (const [name, text] of Object.entries(JSON.parse(files))) {
        mkdirSync(dirname(name), { recursive: true })
        writeFileSync(name, text)
      }
    }
    const action = actions[prompt.split(' ')[0]]
    if (action) action()
    else { full('m1', [{ type: 'text', text: `echo: ${line.message.content}` }]); result() }
  } else if (line.request?.subtype === 'initialize') {
    out({ type: 'control_response', response: { subtype: 'success', request_id: line.request_id, response: { account: { email: 'a@b.c', subscriptionType: 'Claude Pro' } } } })
  } else if (line.request?.subtype === 'get_usage') {
    if (process.env.CLAUDE_CONFIG_DIR?.endsWith('claudeA')) out({ type: 'control_response', response: { subtype: 'error', request_id: line.request_id, error: 'Not signed in' } })
    else out({ type: 'control_response', response: { subtype: 'success', request_id: line.request_id, response: { subscription_type: 'pro', rate_limits: { limits: [
      { kind: 'session', group: 'session', percent: 19, resets_at: '2026-12-22T14:30:00+00:00', scope: null },
      { kind: 'weekly_all', group: 'weekly', percent: 134, resets_at: null, scope: null },
      { kind: 'weekly_scoped', group: 'weekly', percent: 5, resets_at: null, scope: { model: { display_name: 'Big' } } }] } } } })
  } else if (line.request?.subtype === 'mcp_status') {
    // 'later' connects at the second look; 'locked' until someone has asked to sign in.
    globalThis.looks = (globalThis.looks ?? 0) + 1
    const names = Object.keys(JSON.parse(readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')).mcpServers)
    out({ type: 'control_response', response: { subtype: 'success', request_id: line.request_id, response: { mcpServers: names.map((name) => ({
      name, status: name === 'locked' ? (globalThis.signedIn ? 'connected' : 'needs-auth') : globalThis.looks > 1 ? 'connected' : 'pending', tools: [{ name: 'a' }, { name: 'b' }],
    })) } } })
  } else if (line.request?.subtype === 'mcp_authenticate') {
    globalThis.signedIn = true
    out({ type: 'control_response', response: { subtype: 'success', request_id: line.request_id, response: { authUrl: 'https://sign.in/' + line.request.serverName } } })
  } else if (line.type === 'control_response') {
    full('m2', [{ type: 'text', text: 'answered' }])
    result()
  }
}).on('close', () => { if (process.listenerCount('SIGINT') === 0) process.exit(process.exitCode ?? 0) })
