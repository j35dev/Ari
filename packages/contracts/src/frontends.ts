import { z } from 'zod'

/**
 * A custom frontend replaces Ari's whole window with a build of an edited copy
 * of its source. Ari's main process, sessions and settings stay as installed.
 */
export const frontendIdSchema = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9-]{0,39}$/,
    'Use a short lowercase name such as focus-mode: letters, digits and dashes.',
  )

/** Written into a build by `apps/desktop/frontend.config.ts`. */
export const FRONTEND_MANIFEST = 'ari-frontend.json'
export const frontendManifestSchema = z.object({
  /** The Ari version whose source this was built from. */
  ariVersion: z.string().min(1).max(64),
})

export const customFrontendSchema = z.object({
  id: frontendIdSchema,
  name: z.string().trim().min(1).max(60),
  /** Folder of Ari's own copy of the build that runs, inside the builds folder. */
  build: z.string().min(1).max(200),
  /** Null when the build does not say. */
  ariVersion: z.string().max(64).nullable(),
  updatedAt: z.number(),
  /** Why Ari last went back to its own window; cleared when it starts again. */
  problem: z.string().max(2_000).nullable().default(null),
})
export type CustomFrontend = z.infer<typeof customFrontendSchema>

export const frontendStateSchema = z.object({
  /** The one in the window; null is Ari's own. */
  active: frontendIdSchema.nullable(),
  frontends: z.array(customFrontendSchema).max(24),
})
export type FrontendState = z.infer<typeof frontendStateSchema>

export const frontendLibraryEventSchema = frontendStateSchema.extend({
  /** Installed Ari version, to tell a frontend made for another one. */
  ariVersion: z.string(),
})
export type FrontendLibraryEvent = z.infer<typeof frontendLibraryEventSchema>

/** What `ari frontend use` puts in the window. */
export const frontendUseSchema = z
  .object({
    id: frontendIdSchema,
    name: z.string().trim().min(1).max(60).optional(),
    /** Absolute path of a finished build. Left out, the build Ari already has. */
    directory: z.string().min(1).max(4096).optional(),
  })
  .strict()
export type FrontendUse = z.infer<typeof frontendUseSchema>

/** What the `ari frontend` command needs to work on a copy of Ari's source. */
export interface FrontendWorkshop {
  ariVersion: string
  /** Where the source comes from, and the refs to try, best first. */
  repository: string
  refs: string[]
  /** Folder holding one source copy per frontend. */
  sources: string
  tools: string
}

/** What an agent needs to rework the window well. `ari frontend guide` prints it. */
export const frontendAuthoringGuide = [
  "A custom frontend is your own version of Ari's whole window: layout, navigation, components, motion, new views. You edit a copy of Ari's real source, so everything that exists can be changed, moved, removed or replaced, and everything you leave alone keeps working.",
  '',
  'Workflow:',
  "1. `ari frontend create <id> --name \"<Name>\"` copies Ari's source at the installed version and installs what it needs. It returns the folder. This takes a few minutes the first time.",
  '2. Edit files in that folder with your normal tools. Only the window is replaced, so change apps/desktop/src/renderer and packages/ui. Changes to src/main, src/preload, packages/engine or packages/contracts have no effect: the installed app supplies those.',
  '3. `ari frontend build <id>` builds the window, records your edits as a commit and shows the result in the user’s window. The first time, Ari asks the user to allow it. If the new window does not start, Ari puts the previous one back and the command prints the errors: fix them and build again.',
  '4. `ari frontend screenshot --json` saves a PNG of the window. Open it and look at it honestly. Never tell the user something works because the build passed; look. Then fix what is wrong and build again.',
  '5. Tell the user what changed and ask how it feels. Keep the same id for changes to the same frontend.',
  '',
  'Where things are (under apps/desktop/src/renderer/src unless noted):',
  '- App.tsx: the shell. Panes, routing between views, keyboard shortcuts.',
  '- shell/: Sidebar, Titlebar, tabs, context menus.',
  '- features/composer: the message box, model picker and "/" menu. features/transcript: the chat itself.',
  '- features/<name>: one folder per area, such as session, files, diffs, terminal, browser, settings, bots, aria.',
  '- styles/index.css and packages/ui/src/tokens.css: design tokens and global styles. packages/ui/src/components: shared controls.',
  '- lib/rpc.ts: how the window talks to Ari: rpc.invoke(method, params) and rpc.subscribe(stream, params, listener). Methods and results are typed in packages/contracts/src/rpc.ts. Call only methods that exist there.',
  '',
  'Rules:',
  "- Read the code around a change first and follow its patterns. Tailwind classes use the theme tokens (bg-surface-1, text-fg-muted, border-border). Keep using them, not fixed colors, so the user's themes still work.",
  '- Keep working: permission prompts and questions from agents, stop, sending a message, switching sessions, and Settings → Appearance. Hiding one of these leaves the user stuck. Keep <FrontendReady /> in main.tsx; without it Ari thinks the window failed to start.',
  '- Every layout must work from 480x360 up to a large monitor. Panels collapse or overlay when narrow, menus and dialogs stay inside the window and scroll, text never overlaps, nothing scrolls sideways. Use flex, grid, min-w-0, container queries and max-height, not fixed sizes. Check with `ari frontend screenshot --size 640x480 --json` as well as the full size.',
  '- Respect prefers-reduced-motion, visible keyboard focus and labels on icon buttons.',
  '- No scripts, styles or fonts from the network: the window blocks them. Add files to the source instead. Do not add packages unless the request needs one.',
  '- `ari frontend check <id>` runs the type checker. Use it after larger changes and before you call the work done.',
  '',
  'Other commands: `ari frontend list`, `ari frontend use <id>` (show one that is already built), `ari frontend restore` (back to Ari’s own window), `ari frontend update <id>` (move your edits onto the installed Ari version after Ari updated; resolve any conflicts it lists, run `ari frontend update <id> --continue`, then build), `ari frontend remove <id>` (deletes its source and build; ask first). Your edits are git commits in the source folder, so `git log` and `git revert` undo a step.',
  'The user can always go back: Settings → Appearance → Your frontends, "Use Ari’s own window" in the tray menu, or Ctrl/⌘+Alt+Shift+T.',
].join('\n')
