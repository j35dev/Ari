/** A notice row inside a card: a glyph, a sentence, and its actions. */
export function NoticeRow({
  tone,
  children,
  actions,
}: {
  tone: 'attention' | 'error'
  children: React.ReactNode
  actions?: React.ReactNode
}) {
  return (
    <div className="flex items-start gap-3 px-4 py-3">
      <span aria-hidden className="ari-status mt-[3px]" data-status={tone} />
      <div className="min-w-0 flex-1 text-[13px] text-fg">{children}</div>
      {actions != null ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </div>
  )
}
