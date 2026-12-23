import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    // Allow the Vercel/E2B preview proxy host.
    allowedHosts: ['.e2b.app', 'localhost', '127.0.0.1'],
  },
  preview: {
    host: true,
    allowedHosts: ['.e2b.app', 'localhost', '127.0.0.1'],
  },
})
