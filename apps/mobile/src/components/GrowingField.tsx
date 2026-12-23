import type { ComponentProps, ReactNode } from 'react'

const WORDS =
  'col-start-1 row-start-1 min-w-0 px-4 pb-1 pt-3 text-[16px] leading-6 [overflow-wrap:anywhere]'

/**
 * A field as tall as its words, up to the height in `className`. A hidden copy
 * of the words sets it, so typing never measures the screen: measuring shrank
 * the field for a moment on every letter, which moved the chat above it.
 */
export function GrowingField({
  value,
  className = '',
  ...field
}: Omit<ComponentProps<'textarea'>, 'value'> & { value: string }): ReactNode {
  return (
    <div className={`grid overflow-hidden ${className}`}>
      <div aria-hidden className={`${WORDS} invisible whitespace-pre-wrap`}>
        {/* A last empty line has height only with something on it. */}
        {`${value}\u200b`}
      </div>
      <textarea
        {...field}
        value={value}
        rows={1}
        className={`${WORDS} block size-full max-h-[inherit] resize-none bg-transparent outline-none placeholder:text-fg-subtle`}
      />
    </div>
  )
}
