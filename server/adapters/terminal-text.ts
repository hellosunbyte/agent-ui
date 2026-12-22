const MAX_SEQUENCE = 4096

/**
 * Turns terminal output into plain text: drops ANSI/OSC sequences and applies carriage returns, so
 * a spinner leaves only its last state. All state survives chunk boundaries.
 */
export class TerminalText {
  text = ''
  /** Shortest `text` has been since the caller last reset this; below what was shown means it was rewritten. */
  lowest = 0
  private state: 'text' | 'escape' | 'charset' | 'csi' | 'string' | 'string-escape' = 'text'
  private sequence = ''
  private lineStart = 0
  private returned = false

  feed(chunk: string): void {
    let plain = ''
    const flush = () => { this.text += plain; plain = '' }
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i]
      const code = chunk.charCodeAt(i)
      switch (this.state) {
        case 'text':
          if (code >= 0x20 && (code < 0x7f || code > 0x9f)) {
            if (this.returned) { flush(); this.eraseLine() }
            plain += c
          } else if (c === '\n') {
            this.returned = false
            plain += c
            flush()
            this.lineStart = this.text.length
          } else if (c === '\t') plain += c
          else if (c === '\r') this.returned = true
          else if (c === '\b') { flush(); this.back(1) }
          else if (c === '\x1b') this.state = 'escape'
          else if (code === 0x9b) { this.state = 'csi'; this.sequence = '' }
          break
        case 'escape':
          this.sequence = ''
          if (c === '[') this.state = 'csi'
          else if (c === ']' || c === 'P' || c === 'X' || c === '^' || c === '_') this.state = 'string'
          else if (code >= 0x20 && code <= 0x2f) this.state = 'charset'
          else if (c !== '\x1b') this.state = 'text'
          break
        case 'charset':
          if (code >= 0x30) this.state = 'text'
          break
        case 'csi':
          if (c === '\x1b') { this.state = 'escape'; break }
          if (code >= 0x40 && code <= 0x7e) {
            this.state = 'text'
            flush()
            this.csi(c, this.sequence)
          } else if ((this.sequence += c).length > 64) this.state = 'text'
          break
        case 'string':
          if (c === '\x07' || code === 0x9c) this.state = 'text'
          else if (c === '\x1b') this.state = 'string-escape'
          else if ((this.sequence += c).length > MAX_SEQUENCE) this.state = 'text' // never terminated
          break
        case 'string-escape':
          this.state = c === '\\' ? 'text' : 'string'
          break
      }
    }
    flush()
  }

  private csi(final: string, params: string): void {
    const n = Number.parseInt(params, 10) || 0
    if (final === 'K' && (n === 2 || this.returned)) this.eraseLine()
    else if (final === 'G' && n <= 1) this.returned = true
    else if (final === 'D') this.back(n || 1)
  }

  private eraseLine(): void {
    this.returned = false
    this.truncate(this.lineStart)
  }

  private back(n: number): void {
    this.truncate(Math.max(this.lineStart, this.text.length - n))
  }

  private truncate(length: number): void {
    this.text = this.text.slice(0, length)
    this.lowest = Math.min(this.lowest, length)
  }
}

export function plainText(raw: string): string {
  const t = new TerminalText()
  t.feed(raw)
  return t.text
}
