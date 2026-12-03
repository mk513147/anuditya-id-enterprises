/// <reference types="vitest/config" />
import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  test: { environment: 'node', env: { VITE_DATA_SOURCE: 'mock' }, include: ['src/**/*.test.{ts,tsx}', 'supabase/verification/verify-public-api.test.mjs', 'supabase/maintenance/*.test.mjs'] },
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
})
