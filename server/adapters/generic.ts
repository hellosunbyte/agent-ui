import type { Message } from '../../shared/types.ts'
import type { Adapter } from './types.ts'
import { TerminalText } from './terminal-text.ts'

const MAX_TRANSCRIPT = 60_000
/** Linux limits one argument to 128 KB; macOS limits all arguments and the environment together to 1 MB. */
const MAX_ARGUMENT_BYTES = process.platform === 'linux' ? 120_000 : 700_000

function messageText(message: Message): string {
  return message.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n\n').trim()
}

/** These CLIs remember nothing between runs, so earlier messages are sent along. */
export function withTranscript(prompt: string, history: Message[], maxChars = MAX_TRANSCRIPT): string {
  const entries: string[] = []
  let left = maxChars
  for (const message of history.toReversed()) {
    const text = messageText(message)
    if (!text) continue
    const label = message.role === 'user' ? 'User: ' : 'Assistant: '
    const entry = label + text
    if (entry.length > left) {
      const room = left - label.length - 1
      if (room > 200) entries.push(`${label}…${text.slice(-room)}`)
      break
    }
    entries.push(entry)
    left -= entry.length + 2
  }
  if (!entries.length) return prompt
  return `Our conversation so far:\n\n${entries.reverse().join('\n\n')}\n\n---\n\nReply to my new message:\n\n${prompt}`
}

export const generic: Adapter = (input, sink) => {
  const inArgument = input.agent.args.some((a) => a.includes('{prompt}'))
  let budget = MAX_TRANSCRIPT
  if (inArgument) {
    const room = MAX_ARGUMENT_BYTES - Buffer.byteLength(input.prompt) - 200
    if (room < 0) throw new Error(`This message is too long: ${input.agent.name} takes it as a command-line argument, which has a size limit.`)
    budget = Math.min(budget, Math.floor(room / 3)) // at most 3 UTF-8 bytes per UTF-16 unit
  }
  const prompt = withTranscript(input.prompt, input.history, budget)
  const args = input.agent.args.map((arg) => {
    // One pass, so that a "{model}" typed in the message stays as typed.
    const value = arg.replace(/\{(prompt|model)\}/g, (_, key) => (key === 'prompt' ? prompt : input.model))
    return arg.startsWith('{prompt}') && value.startsWith('-') ? ` ${value}` : value // not a flag
  })

  const terminal = new TerminalText()
  let shown = 0
  return {
    args,
    stdin: inArgument ? '' : prompt,
    onStdout(chunk) {
      terminal.lowest = terminal.text.length
      terminal.feed(chunk)
      const { text } = terminal
      if (!shown && !text.trim()) return
      if (terminal.lowest >= shown) sink.delta('text', 'output', text.slice(shown))
      else sink.upsert({ type: 'text', id: 'output', text })
      shown = text.length
    },
    onEnd() {},
  }
}
