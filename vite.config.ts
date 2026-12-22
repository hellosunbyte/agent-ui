import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5180, // Keeps the Host header, which the server compares with Origin.
    proxy: { '/api': { target: 'http://127.0.0.1:4180', changeOrigin: false } },
  },
})
