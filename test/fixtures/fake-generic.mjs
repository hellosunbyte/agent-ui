#!/usr/bin/env node
// Prints back what it was given, or raw terminal noise in small pieces.
import { readFileSync } from 'node:fs'

const args = process.argv.slice(2)
if (args[0] === 'noise') {
  const pieces = ['\u001b[3', '1mRed\u001b', '[0m \u001b]0;ti', 'tle\u0007ok\n', 'load 10%', '\rload 1', '00%\r', '\n', '\u001b[?25', 'l\u280b\r\u001b[K', 'end']
  for (const piece of pieces) {
    process.stdout.write(piece)
    await new Promise((r) => setTimeout(r, 15))
  }
} else if (args[0] === 'broken') {
  console.error('no such model')
  process.exit(2)
} else process.stdout.write(JSON.stringify({ args, stdin: readFileSync(0, 'utf8') }))
