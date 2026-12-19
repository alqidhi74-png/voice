import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

export default defineConfig({
  plugins: [react()],
  // Production uses the same-origin /api rewrite in the root vercel.json.
  // Keep local development's configurable API URL and proxy unchanged.
  define: process.env.VERCEL === '1'
    ? { 'import.meta.env.VITE_API_BASE_URL': JSON.stringify('/api') }
    : {},
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
    open: true,
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
})

