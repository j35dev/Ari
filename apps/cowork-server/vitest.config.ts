import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // The suites bind real sockets; a loaded Windows runner needs the headroom.
    testTimeout: 20_000,
    setupFiles: ['../../scripts/test-waits.ts'],
  },
})
