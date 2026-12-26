import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, './src') },
  },
  server: {
    // NETLAB_API points the dev server at a backend on another port, e.g. http://127.0.0.1:8100
    proxy: { '/api': process.env.NETLAB_API ?? 'http://127.0.0.1:8000' },
  },
})
