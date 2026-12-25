import { themeAuthoringPrompt } from './themes'
import { widgetAuthoringPrompt } from './widgets'

const CUSTOMIZE_RE = /^\/ari\s+customi[sz]e(?:\s+([\s\S]+))?$/i

/** What the agent is told for `/ari customize <request>`. */
function customizeInstructions(request: string): string {
  return (
    `Customize the Ari desktop app itself for this request: ${request}\n\n` +
    'This is about the Ari window the user is looking at, not the project in this session: leave the project files alone. ' +
    'Ari can be customized at three levels. Use the lightest one that fully delivers the request, and combine them when it needs more than one:\n' +
    '1. Theme: colors, fonts, wallpaper, corner shapes, small CSS touches. Run `ari theme schema --json` first.\n' +
    '2. Widget: one small live panel in the sidebar or title bar, such as the weather or GitHub activity. Run `ari widget schema --json` first.\n' +
    "3. Frontend: anything about structure or behavior. A new layout or navigation, moved or removed parts, new views, different components or motion, or a complete redesign. You edit a copy of Ari's real source. Run `ari frontend guide` first.\n" +
    'If the user asks for a redesign, or describes a different app, that is a frontend, not a theme: do not deliver a recolor. ' +
    'Each command returns a guide; follow it. If this changes something you built before, find it with `ari theme list --json`, `ari widget list --json` or `ari frontend list --json` and keep its ID. ' +
    'If the request needs something only the user knows (a city, a user name), ask before building; otherwise make the design decisions yourself. ' +
    'Check the result with `ari frontend screenshot --json`, look at the picture, and fix what is wrong before you say it is done. ' +
    'Then tell the user what changed, that Settings → Appearance can switch it off, and ask how it looks so you can refine it together.'
  )
}

/**
 * Turns Ari's own customization commands into instructions for the agent. The
 * older `/ari theme` and `/ari widget` still go straight to their level. Only
 * the start of a prompt counts, and the transcript keeps what the user typed.
 */
export function customizationPrompt(text: string): string {
  const match = CUSTOMIZE_RE.exec(text.trim())
  if (match)
    return customizeInstructions(
      match[1]?.trim() ||
        'The user has not said what they want yet. Ask, with two or three short examples, before building anything.',
    )
  return widgetAuthoringPrompt(themeAuthoringPrompt(text))
}
