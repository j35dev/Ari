import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { mainCommonjsShimPlugin } from './packaging/main-commonjs-shim'

function buildCommit(): string | null {
  try {
    if (
      execFileSync('git', ['status', '--porcelain'], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
      }).trim()
    )
      return null
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
    }).trim()
  } catch {
    return null
  }
}

export default defineConfig({
  main: {
    define: { __ARI_BUILD_COMMIT__: JSON.stringify(buildCommit()) },
    plugins: [mainCommonjsShimPlugin()],
    // Keep function and class names in production crash reports.
    esbuild: { keepNames: true },
    build: {
      minify: 'esbuild',
      rollupOptions: {
        // Bundle workspace sources (@ari/*) into out/main — Node's runtime
        // loader cannot execute the raw TS sources, and the packaged asar
        // only ships out/**. Only true runtime externals stay external.
        // Claude Agent SDK is pure JS and declared as a desktop devDependency
        // so it is bundled here. It always launches the user's detected CLI.
        external: [
          /^node:/,
          'electron',
          // The Qoder SDK loads daemon/session resources relative to its package.
          '@qoder-ai/qoder-agent-sdk',
          // Keep ws's guarded optional native peer loading at runtime. Vite's
          // development placeholder otherwise throws before Ari can start.
          'ws',
          '@lydell/node-pty',
          'electron-updater',
          'koffi',
          'transcribe-cpp',
          'sherpa-onnx-node',
          // Loads its WebAssembly and its helper threads from files beside it.
          /^phonon-tts/,
          'uiohook-napi',
        ],
        input: {
          index: 'src/main/index.ts',
          'voice-worker': 'src/main/speech/voice-worker.ts',
          'voice-thread': 'src/main/speech/voice-thread.ts',
          'speech-worker': 'src/main/speech/worker.ts',
          'dictation-worker': 'src/main/speech/dictation-worker.ts',
          'audio-ducking-worker': 'src/main/speech/audio-ducking-worker.ts',
          // The team server this computer can host, run in a utility process.
          'cowork-host': 'src/main/cowork-host-worker.ts',
        },
      },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/preload/index.ts'),
          widget: resolve('src/main/aria-widget/preload.ts'),
          'snapshot-selector': resolve('src/main/snapshots/selector-preload.ts'),
        },
        output: {
          // Sandboxed renderers require a CommonJS preload script.
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },
  renderer: {
    server: process.env.ARI_DEV_RENDERER_PORT
      ? { port: Number(process.env.ARI_DEV_RENDERER_PORT), strictPort: true }
      : undefined,
    plugins: [react()],
    worker: { format: 'es' },
    build: {
      minify: 'esbuild',
      // The window's security policy has no data: fonts, so a small font must stay a file.
      assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined),
      rollupOptions: {
        input: {
          index: resolve('src/renderer/index.html'),
          widget: resolve('src/renderer/widget/index.html'),
        },
      },
    },
  },
})
