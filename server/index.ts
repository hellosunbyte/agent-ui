import { fileURLToPath } from 'node:url'
import { createApp } from './app.ts'
import { killAllNow } from './process.ts'

const port = Number(process.env.PORT || 4180)
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`PORT must be a number between 0 and 65535, not "${process.env.PORT}".`)
  process.exit(1)
}

const app = await createApp({ distDir: fileURLToPath(new URL('../dist', import.meta.url)) })

app.server.on('error', (error: NodeJS.ErrnoException) => {
  console.error(error.code === 'EADDRINUSE'
    ? `Port ${port} is already in use. Agent UI may already be running: open http://localhost:${port}\nTo use another port: PORT=${port + 1} npm start`
    : `Agent UI could not start: ${error.message}`)
  process.exit(1)
})
app.server.listen(port, '127.0.0.1', () => {
  const address = app.server.address()
  console.log(`Agent UI is running at http://localhost:${typeof address === 'object' && address ? address.port : port}`)
})

process.on('exit', killAllNow)
let closing = false
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => {
    if (closing) process.exit(1) // asked twice: do not wait
    closing = true
    app.close().then(() => process.exit(0), (error) => {
      console.error(error)
      process.exit(1)
    })
  })
}
