import { resolve } from 'path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // the renderer's alias (electron.vite.config.ts), so lib modules that import app helpers load in tests
  resolve: { alias: { '@': resolve('src/renderer/src'), '@shared': resolve('src/shared') } },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // several tests do seconds of real file and process work, which passes the 5s default on a busy machine
    testTimeout: 20_000,
    globalSetup: ['src/main/testing/test-temp.ts']
  }
})
