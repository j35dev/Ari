import { createRoot } from 'react-dom/client'
import '@ari/ui/fonts'
import { ThemeProvider } from '@ari/ui/theme-provider'
import { visualizationExamples } from '../../../../packages/ui/src/visualization/examples'
import { Markdown } from '../../src/components/Markdown'
import '@ari/ui/visualization.css'
import '../../src/styles/index.css'

/** Every table shape and visual a reply can hold, at phone width: `?show=tables|visuals&only=bar`. */
const query = new URLSearchParams(location.search)
const theme = query.get('theme') === 'light' ? 'porcelain' : 'obsidian'
localStorage.setItem('ari.theme', JSON.stringify({ mode: theme, wallpaper: 'none' }))
document.documentElement.dataset.ariTheme = theme

const tables = [
  `The phone side is being built now.

| What you saw | Why | Fix |
| --- | --- | --- |
| Images and documents won't open | Pictures had no tap action. Shared files were only a label saying "on your computer", because the phone had no way to fetch them. | **Computer side done:** the phone can fetch any file an agent shared in that chat, up to 25 MB. Next on the phone: pictures open full screen and documents open in a viewer. |
| Queued messages missing | Your computer never included the queue in what it sent. | **Computer side done:** it is sent now, with \`Send now\` and remove. |
| "Check receipt" | A reply got lost on a bad connection. | The phone checks by itself. |`,
  `Numbers, many columns:

| Model | Jan | Feb | Mar | Apr | May | Jun | Total |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Opus 5.6 | 1,204 | 1,377 | 1,410 | 1,652 | 1,703 | 1,811 | 9,157 |
| Sonnet 5.6 | 804 | 911 | 1,022 | 987 | 1,104 | 1,240 | 6,068 |
| Haiku 5.5 | 220 | 245 | 301 | 299 | 342 | 377 | 1,784 |`,
  `Short:

| Check | Result |
| --- | --- |
| Type check | Passed |
| Tests | 1,204 passed |
| Lint | **2 warnings** |`,
  `Two columns, long text:

| Setting | What it does |
| --- | --- |
| Keep awake | Stops your computer from going to sleep while an agent is still working on something. |
| Ask first | Every command waits for you. |`,
  `Paths and code:

| File | Change |
| --- | --- |
| \`apps/desktop/src/renderer/src/features/session/SessionView.tsx\` | Resizable side panel |
| \`packages/ui/src/usage/limits.ts\` | New |`,
]
const show = query.get('show') ?? 'tables'
const only = query.get('only')?.split(',')
const replies =
  show === 'tables'
    ? tables
    : visualizationExamples
        .filter(({ spec }) => !only || only.includes(String(spec['type'])))
        .map(({ spec }) => '```ari-viz\n' + JSON.stringify(spec) + '\n```')

createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <style>{`html,body{height:auto;overflow:visible}#root{position:static;height:auto;overflow:visible}`}</style>
    <main className="flex flex-col gap-6 bg-bg px-5 py-6 text-fg">
      {replies.map((text, i) => (
        <article key={i} data-reply={i}>
          <Markdown text={text} />
        </article>
      ))}
    </main>
  </ThemeProvider>,
)
