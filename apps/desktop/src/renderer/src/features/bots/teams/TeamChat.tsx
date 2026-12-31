import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import type { Bot, BotView, Team, TeamThread } from '@ari/contracts/bots'
import { Dialog } from '@ari/ui/dialog'
import { Popover } from '@ari/ui/popover'
import { rpc } from '../../../lib/rpc'
import { cx, iconButton, menuItem, outlineButton, quietButton } from '../../../lib/recipes'
import { ApprovalCard } from '../../approvals/ApprovalCard'
import { QuestionPanel } from '../../approvals/QuestionPanel'
import { stageImages } from '../../composer/stage-images'
import { useBotSession } from '../chat/use-bot-session'
import { BotAvatar, TeamMark, botTint } from '@ari/ui/bot-avatar'
import { errorText, refreshBots, setBotsRoute, useBots } from '../bots-store'
import { ChatHeader, ChatIntro, ChatNotice, ChatRequestHeading } from '../chat/chat-parts'
import { useLazyChat } from '../chat/lazy-chat'
import { useChatScroll } from '../chat/use-chat-scroll'
import { TeamComposer } from './TeamComposer'
import { TeamFormDialog, type TeamFormValue } from './TeamForm'
import { TeamMessages, teamItemHeight, teamItems } from './TeamMessages'
import { TeamPanel } from './TeamPanel'

/** There is no push channel for teams: the thread is re-read, faster while bots answer. */
export const TEAM_POLL_WORKING_MS = 2000
export const TEAM_POLL_IDLE_MS = 6000

type Editing = 'rename' | 'members' | 'lead' | 'delete'

/** `Scout`, `Scout and Forge`, `Scout, Forge and Quill`. */
export function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`
}

/** First messages for a team: one for everyone, one that hands over, one named to a member. */
export function teamTries(members: readonly Bot[], lead: Bot | undefined): string[] {
  const other = members.find((bot) => bot.id !== lead?.id)
  return [
    `${members.map((bot) => `@${bot.name}`).join(' ')} say in one line what you can take on`,
    'Split this between you and report back together: ',
    ...(other ? [`@${other.name} take a look at `] : []),
  ]
}

function visible(): boolean {
  return document.visibilityState !== 'hidden'
}

/** The team's thread, re-read on a timer while the chat is on screen. */
function useTeamThread(teamId: string): {
  thread: TeamThread | null
  error: string | null
  apply: (thread: TeamThread) => void
  fail: (reason: unknown) => void
  reload: () => Promise<void>
} {
  const [thread, setThread] = useState<TeamThread | null>(null)
  const [error, setError] = useState<string | null>(null)
  // A slow read must not overwrite what a later send or stop already returned.
  const request = useRef(0)

  const apply = useCallback((next: TeamThread): void => {
    request.current++
    setThread(next)
    setError(null)
  }, [])
  const fail = useCallback((reason: unknown): void => setError(errorText(reason)), [])
  const reload = useCallback(async (): Promise<void> => {
    const mine = ++request.current
    try {
      const next = await rpc.invoke('bots.teams.thread', { teamId })
      if (mine !== request.current) return
      setThread(next)
      setError(null)
    } catch (reason) {
      if (mine === request.current) setError(errorText(reason))
    }
  }, [teamId])

  const working = (thread?.workingBotIds.length ?? 0) > 0
  useEffect(() => {
    void reload()
    const timer = setInterval(
      () => {
        if (visible()) void reload()
      },
      working ? TEAM_POLL_WORKING_MS : TEAM_POLL_IDLE_MS,
    )
    return () => clearInterval(timer)
  }, [reload, working])

  return { thread, error, apply, fail, reload }
}

function TeamAttention({ sessionId, name }: { sessionId: string; name: string }) {
  const { approvals, question, respondApproval, answer, error } = useBotSession(sessionId)
  if (approvals.length === 0 && question === null && !error) return null
  return (
    <section aria-label={`Requests from ${name}`} className="bot-chat-request">
      <ChatRequestHeading>{name} needs your input</ChatRequestHeading>
      {approvals.map((approval, index) => (
        <ApprovalCard
          key={approval.approvalId}
          approvalId={approval.approvalId}
          toolName={approval.toolName}
          summaryJson={approval.summaryJson}
          options={approval.options}
          position={index + 1}
          total={approvals.length}
          onRespond={(response) => respondApproval(approval.approvalId, response)}
        />
      ))}
      {question === null ? null : (
        <QuestionPanel
          key={question.inputId}
          prompt={question.prompt}
          choicesJson={question.choicesJson}
          onRespond={answer}
          onCancel={() => answer('')}
        />
      )}
      {error ? (
        <ChatNotice tone="error" alert>
          {error}
        </ChatNotice>
      ) : null}
    </section>
  )
}

/**
 * A team's chat: the header, the conversation of the user and the member
 * bots, the composer with its `@` picker, and the panel beside it. It draws
 * both stage panes, like a bot's chat.
 */
export function TeamChat({
  teamId,
  projectNameOf = () => null,
  onOpenSession = () => undefined,
}: {
  teamId: string
  projectNameOf?: (projectId: string) => string | null
  /** Leaves the Bots space for a session a member started in a project. */
  onOpenSession?: (sessionId: string) => void
}): React.JSX.Element | null {
  const { bots, teams, panelOpen } = useBots()
  const { thread, error, apply, fail, reload } = useTeamThread(teamId)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [draft, setDraft] = useState<{ text: string } | null>(null)

  // The thread's copy is the newest; the roster's shows the header before it arrives.
  const team: Team | undefined =
    thread?.team ?? teams?.find((view) => view.team.id === teamId)?.team
  const { viewport, content, onScroll, followLatest } = useChatScroll(thread !== null)
  const roster = useMemo(() => bots ?? [], [bots])
  const byId = useMemo(
    () => new Map<string, Bot>(roster.map((view) => [view.bot.id, view.bot])),
    [roster],
  )
  const members: BotView[] = useMemo(
    () => (team?.botIds ?? []).flatMap((id) => roster.find((view) => view.bot.id === id) ?? []),
    [team?.botIds, roster],
  )
  const memberBots = useMemo(() => members.map((view) => view.bot), [members])
  const items = useMemo(() => teamItems(thread?.messages ?? []), [thread?.messages])
  const lazy = useLazyChat(viewport, items, teamId, teamItemHeight)
  const workingBotIds = thread?.workingBotIds ?? []
  const waitingThreads = thread?.waitingThreads ?? []
  const lastId = items.at(-1)?.key ?? null

  // Opening the chat, or a new message arriving while it is open, marks it read.
  useEffect(() => {
    if (!visible()) return
    void rpc.invoke('bots.teams.seen', { teamId }).catch(() => undefined)
  }, [teamId, lastId])

  if (!team) return null

  const lead = members.find((view) => view.bot.id === team.leadBotId) ?? members[0]
  const colour = lead?.bot.look.colour ?? 0
  const colours = memberBots.map((bot) => bot.look.colour)
  const empty = items.length === 0 && workingBotIds.length === 0 && waitingThreads.length === 0
  const update = async (patch: Partial<TeamFormValue>): Promise<void> => {
    await rpc.invoke('bots.teams.update', { teamId, patch })
    await Promise.all([reload(), refreshBots()])
  }
  const open = (next: Editing): void => {
    setMenuOpen(false)
    setEditing(next)
  }

  return (
    <>
      <section
        aria-label={team.name}
        className="ari-stage bot-chat bot-tint flex min-w-0 flex-1 flex-col"
        style={botTint(colour)}
      >
        <ChatHeader
          name={team.name}
          subtitle={nameList(memberBots.map((bot) => bot.name))}
          mark={<TeamMark colours={colours} size={30} />}
        >
          <Popover open={menuOpen} onOpenChange={setMenuOpen}>
            <Popover.Trigger aria-label="Team options" title="Team options" className={iconButton}>
              <MoreHorizontal size={16} strokeWidth={1.7} aria-hidden />
            </Popover.Trigger>
            <Popover.Content side="bottom" align="end" role="menu" className="w-48">
              <button
                type="button"
                role="menuitem"
                onClick={() => open('rename')}
                className={menuItem}
              >
                Rename
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => open('members')}
                className={menuItem}
              >
                Manage members
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => open('lead')}
                className={menuItem}
              >
                Set lead
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => open('delete')}
                className={cx(menuItem, 'text-danger hover:text-danger')}
              >
                Delete team
              </button>
            </Popover.Content>
          </Popover>
        </ChatHeader>

        <div ref={viewport} onScroll={onScroll} className="ari-scroll bot-chat-viewport">
          <div ref={content} className="bot-chat-column" data-empty={empty ? '' : undefined}>
            {thread === null ? (
              <div className="bot-chat-opening">
                {error ? (
                  <ChatNotice tone="error" alert>
                    {error}
                  </ChatNotice>
                ) : (
                  <p role="status">Opening the chat…</p>
                )}
              </div>
            ) : empty ? (
              <ChatIntro
                mark={
                  <span className="flex items-end -space-x-2">
                    {memberBots.map((bot) => (
                      <BotAvatar key={bot.id} look={bot.look} size={52} />
                    ))}
                  </span>
                }
                title={`${team.name} is ready`}
                tries={teamTries(memberBots, lead?.bot)}
                onTry={(text) => setDraft({ text })}
              >
                {lead
                  ? `${lead.bot.name} answers by default. Use @ to bring in another bot.`
                  : null}
              </ChatIntro>
            ) : (
              <div className="bot-chat-thread">
                <TeamMessages
                  items={items}
                  lazy={lazy}
                  bots={byId}
                  workingBotIds={workingBotIds.filter(
                    (id) => !waitingThreads.some((entry) => entry.botId === id),
                  )}
                />
                {waitingThreads.map(({ botId, sessionId }) => (
                  <TeamAttention
                    key={sessionId}
                    sessionId={sessionId}
                    name={byId.get(botId)?.name ?? 'Team member'}
                  />
                ))}
              </div>
            )}
          </div>
        </div>

        <footer className="bot-chat-column bot-chat-dock">
          {error && thread !== null ? (
            <ChatNotice tone="error" alert>
              {error}
            </ChatNotice>
          ) : null}
          <TeamComposer
            placeholder={`Message ${team.name}`}
            members={memberBots}
            working={workingBotIds.length > 0}
            draft={draft}
            onSend={async (text, { images, documents }) => {
              try {
                const attachments = images.length > 0 ? await stageImages(images) : []
                apply(
                  await rpc.invoke('bots.teams.send', {
                    teamId,
                    text,
                    ...(attachments.length > 0 ? { attachments } : {}),
                    ...(documents.length > 0 ? { documents } : {}),
                  }),
                )
                followLatest()
                return true
              } catch (reason) {
                fail(reason)
                return false
              }
            }}
            onStop={() => {
              void rpc.invoke('bots.teams.stop', { teamId }).then(apply, fail)
            }}
          />
        </footer>
      </section>

      {panelOpen ? (
        <TeamPanel
          team={team}
          members={members}
          workingBotIds={workingBotIds}
          projectNameOf={projectNameOf}
          onOpenBot={(botId) => setBotsRoute({ kind: 'chat', botId })}
          onOpenSession={onOpenSession}
        />
      ) : null}

      {editing === 'rename' ? (
        <TeamFormDialog
          title="Rename team"
          description="The name shows in the roster and in what the bots are told."
          submitLabel="Save"
          fields={['name']}
          bots={roster}
          team={team}
          onSubmit={({ name }) => update({ name })}
          onClose={() => setEditing(null)}
        />
      ) : editing === 'members' ? (
        <TeamFormDialog
          title="Manage members"
          description="A bot that leaves loses its place in this chat. A bot that joins starts from the latest messages."
          submitLabel="Save"
          fields={['bots']}
          bots={roster}
          team={team}
          onSubmit={({ botIds }) => update({ botIds })}
          onClose={() => setEditing(null)}
        />
      ) : editing === 'lead' ? (
        <TeamFormDialog
          title="Set lead"
          description="Pick who answers when a message names nobody."
          submitLabel="Save"
          fields={['lead']}
          bots={roster}
          team={team}
          onSubmit={({ leadBotId }) => update({ leadBotId })}
          onClose={() => setEditing(null)}
        />
      ) : editing === 'delete' ? (
        <DeleteTeamDialog
          team={team}
          onDeleted={() => {
            setBotsRoute({ kind: 'home' })
            void refreshBots()
          }}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  )
}

function DeleteTeamDialog({
  team,
  onDeleted,
  onClose,
}: {
  team: Team
  onDeleted: () => void
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content>
        <Dialog.Title>Delete {team.name}?</Dialog.Title>
        <Dialog.Description>
          The team&apos;s chat is deleted and anything its bots are answering here stops. The bots
          themselves stay.
        </Dialog.Description>
        {failure ? (
          <p role="alert" className="mt-3 text-[13px] text-danger">
            {failure}
          </p>
        ) : null}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} className={quietButton}>
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setBusy(true)
              setFailure(null)
              rpc
                .invoke('bots.teams.delete', { teamId: team.id })
                .then(onDeleted, (reason: unknown) => {
                  setBusy(false)
                  setFailure(errorText(reason))
                })
            }}
            className={cx(outlineButton, 'text-danger')}
          >
            {busy ? 'Deleting…' : 'Delete team'}
          </button>
        </div>
      </Dialog.Content>
    </Dialog>
  )
}
