import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { build } from 'esbuild'
import { defineConfig, type Plugin } from 'vite'
import { FRONTEND_MANIFEST } from '../../packages/contracts/src/frontends'
import { version } from './package.json'

const outDir = resolve('frontend-dist')

/**
 * Libraries that are most of the bundle and never part of a redesign. Each is
 * imported by one or two modules, so it can stand outside the main build.
 */
const LIBRARIES: Record<string, string> = {
  shiki: 'shiki',
  mermaid: 'mermaid',
  'pdfjs-dist': 'pdfjs',
  'docx-preview': 'docx-preview',
  'read-excel-file/browser': 'read-excel-file',
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  )

/** Leaves LIBRARIES out of a bundle, to be loaded from the prebuilt copies. */
const separateLibraries = (): Plugin => ({
  name: 'ari:separate-libraries',
  enforce: 'pre',
  resolveId: (source) =>
    Object.hasOwn(LIBRARIES, source) ? { id: source, external: true } : null,
})
const output = { paths: (id: string) => (LIBRARIES[id] ? `./lib/${LIBRARIES[id]}.js` : id) }

/** Bundles LIBRARIES once per lockfile, so an edit rebuilds only Ari's own code. */
function prebuiltLibraries(): Plugin {
  let folder = ''
  return {
    name: 'ari:prebuilt-libraries',
    async buildStart() {
      const key = createHash('sha256')
        .update(await readFile(resolve('../../pnpm-lock.yaml')))
        .update(JSON.stringify(LIBRARIES))
        .digest('hex')
        .slice(0, 16)
      folder = resolve('node_modules/.ari-frontend', key)
      if (await exists(folder)) return
      // Finished under another name first, so a stopped build leaves nothing half made.
      const draft = `${folder}.${process.pid}`
      await mkdir(resolve('node_modules/.ari-frontend'), { recursive: true })
      await build({
        entryPoints: Object.fromEntries(
          Object.entries(LIBRARIES).map(([name, file]) => [file, name]),
        ),
        absWorkingDir: resolve('.'),
        outdir: draft,
        bundle: true,
        splitting: true,
        format: 'esm',
        platform: 'browser',
        target: 'esnext',
        define: { 'process.env.NODE_ENV': '"production"' },
        logLevel: 'error',
      })
      await rename(draft, folder).catch(() => rm(draft, { recursive: true, force: true }))
    },
    async writeBundle() {
      await cp(folder, resolve(outDir, 'assets/lib'), { recursive: true })
      // The app says so when this was made for another version of it.
      await writeFile(
        resolve(outDir, FRONTEND_MANIFEST),
        JSON.stringify({ ariVersion: version }),
      )
    },
  }
}

/**
 * Builds only Ari's window into `frontend-dist/`, for `ari frontend build`. The
 * installed app supplies the main process and preload, so neither is built here.
 * Files are read from this computer's disk, so it trades their size for speed.
 */
export default defineConfig({
  root: resolve('src/renderer'),
  // Opened from a folder, so every asset is found relative to index.html.
  base: './',
  plugins: [separateLibraries(), prebuiltLibraries(), react()],
  // Workers are bundled on their own, with their own plugins.
  worker: {
    format: 'es',
    plugins: () => [separateLibraries()],
    rollupOptions: { output },
  },
  build: {
    outDir,
    emptyOutDir: true,
    target: 'esnext',
    // The window's security policy has no data: fonts, so a small font must stay a file.
    assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined),
    minify: false,
    reportCompressedSize: false,
    modulePreload: { polyfill: false },
    chunkSizeWarningLimit: 100_000,
    rollupOptions: {
      input: resolve('src/renderer/index.html'),
      output,
    },
  },
})
