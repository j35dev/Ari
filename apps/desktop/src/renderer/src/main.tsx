import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { applyCachedTheme } from '@ari/ui/theme-provider'
// Fonts arrive as a JS module, not through a CSS `@import`: Tailwind inlines
// CSS imports before Vite can rebase their `url()` references, which left the
// vendored woff2 files unbundled in production builds.
import '@ari/ui/fonts'
import { App } from './App'
import { FrontendReady, reportWindowCrash } from './features/frontends'
import { rememberLaunchLook } from './features/moment/launch-look'
import { applyCachedAppearance } from './lib/appearance'
import { ErrorBoundary } from './shell/ErrorBoundary'
import { warmCueAudio } from './lib/cue-audio'
import { installExternalLinkInterceptor } from './lib/external-links'
import { installSelectEscape } from './lib/select-escape'
import './styles/index.css'
import { installDictationTarget } from './features/speech/target'
import '@ari/ui/visualization.css'

const container = document.getElementById('root')
if (!container) throw new Error('missing #root element')

// Runs before the first React paint so a pinned light theme never flashes dark.
applyCachedTheme()
applyCachedAppearance()

rememberLaunchLook()

// Links inside the ADE (agent markdown) open in the OS browser instead of
// navigating the window away; the main process re-guards this as a safety net.
installExternalLinkInterceptor()
installDictationTarget()
installSelectEscape()
warmCueAudio()

createRoot(container).render(
  <StrictMode>
    <ErrorBoundary label="Ari" onCrash={reportWindowCrash}>
      <App />
      <FrontendReady />
    </ErrorBoundary>
  </StrictMode>,
)
