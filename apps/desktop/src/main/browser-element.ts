/**
 * Element context is formatted once in shared code so the main process (which
 * injects the picker and formats the agent prompt) and the renderer (which
 * shows the chips) read the same payload.
 */
export {
  HTML_CAP,
  elementChipLabel,
  formatElementContext,
  formatElementContexts,
  isPickedElement,
  type PickedElement,
} from '../shared/browser-element'
