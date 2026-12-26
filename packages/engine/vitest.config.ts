import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Git-backed suites shell out and move real repositories around; under a
    // fully parallel `pnpm verify` the default 5s is not enough on a loaded
    // Windows runner. The longest orchestration cases spawn enough git to pass
    // 20s there.
    testTimeout: 60_000,
    setupFiles: ['../../scripts/test-waits.ts'],
  },
})
