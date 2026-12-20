// Bundles the server (and the shared contracts it imports) into one file, so the
// Docker image needs no workspace and no TypeScript at runtime.
import { build } from 'esbuild'

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  // ws loads these native speedups only if present.
  external: ['bufferutil', 'utf-8-validate'],
  banner: {
    js: "import { createRequire as __ariRequire } from 'node:module'; const require = __ariRequire(import.meta.url);",
  },
  logLevel: 'info',
})
