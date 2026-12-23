import type { Ref } from 'react'
import { Button } from '@ari/ui/button'
import type { OnboardingFailure } from './onboarding-completion'
import { PrimaryAction, QuietAction, StepTitle } from './SetupParts'

/** How long the finished mark is held before it opens onto the workspace. */
export const LAUNCH_HOLD_MS = 900

/** The last frame: the mark draws itself once more, and Ari opens out of it. */
export function SetupLaunch({
  title,
  saving,
  failure,
  onRetry,
  onWithoutFolders,
  onLeave,
  headingRef,
  primaryRef,
}: {
  title: string
  saving: boolean
  failure: OnboardingFailure | null
  onRetry: () => void
  onWithoutFolders: () => void
  onLeave: () => void
  headingRef: Ref<HTMLHeadingElement>
  primaryRef: Ref<HTMLButtonElement>
}) {
  if (failure === null)
    return (
      <StepTitle ref={headingRef} lead="Opening Ari…">
        {title}
      </StepTitle>
    )
  return (
    <>
      <StepTitle ref={headingRef} lead={<span role="alert">{failure.message}</span>}>
        Almost there
      </StepTitle>
      <div className="mt-7 flex w-full flex-col items-center gap-2">
        <PrimaryAction ref={primaryRef} disabled={saving} onClick={onRetry}>
          Try again
        </PrimaryAction>
        {failure.stage === 'projects' && (
          <Button
            className="h-10! w-full rounded-lg! text-[14px]!"
            disabled={saving}
            onClick={onWithoutFolders}
          >
            Go on without {failure.failedPaths.length === 1 ? 'this folder' : 'these folders'}
          </Button>
        )}
        <QuietAction onClick={onLeave}>Open Ari for now</QuietAction>
      </div>
    </>
  )
}
