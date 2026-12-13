/**
 * Font loading. The selectable faces are bundled (OFL-licensed) so rendering is
 * identical across Windows, macOS, and Linux.
 *
 * This is a TS module rather than a CSS file on purpose. Reaching the fonts
 * through a CSS `@import` chain let Tailwind inline them before Vite could
 * rebase their `url()` references, so the woff2 files were never emitted into
 * production builds and packaged apps silently fell back to system fonts.
 * Importing here keeps them in the JS module graph, where Vite's asset
 * pipeline hashes and emits them. It also resolves the fontsource packages
 * from this package, which is where they are declared.
 */
import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import '@fontsource-variable/geist-pixel'
import '@fontsource-variable/inter'
import '@fontsource-variable/plus-jakarta-sans'
import '@fontsource-variable/dm-sans'
import '@fontsource-variable/instrument-sans'
import '@fontsource-variable/newsreader'
import '@fontsource-variable/jetbrains-mono'
import '@fontsource-variable/fira-code'
import '@fontsource-variable/manrope'
import '@fontsource-variable/source-sans-3'
import '@fontsource-variable/source-serif-4'
