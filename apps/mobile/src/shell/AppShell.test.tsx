// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://phone.test/"}
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useContext } from 'react'
import { OpenFileContext } from '../features/media/chat-files'
import { AppShell } from './AppShell'
const app = vi.hoisted(() => ({
  origin: 'https://phone.test',
  connection: 'connected',
  sessions: [],
  bots: [],
  botsOffered: true,
  session: {
    deviceId: 'phone',
    usable: true,
    supports: (op: string) => op === 'session.create' || op === 'aria.open',
    query: vi.fn(async () => ({ items: [], nextCursor: null })),
    send: vi.fn(async () => ({ ok: true })),
  },
}))
vi.mock('../lib/app-state', () => ({
  useApp: () => app,
}))

vi.mock('../lib/service-worker', () => ({
  registerServiceWorker: vi.fn(),
  applyUpdate: vi.fn(),
  UpdateBanner: () => null,
}))
vi.mock('../features/home/HomeScreen', () => ({
  HomeScreen: (props: {
    onOpen: (id: string) => void
    onSettings: () => void
    onSearch: () => void
  }) => (
    <div>
      <p>Desk</p>
      <button onClick={() => props.onOpen('sess_1')}>Open session</button>
      <button onClick={props.onSettings}>Settings</button>
      <button onClick={props.onSearch}>Search</button>
    </div>
  ),
}))
vi.mock('../features/settings/SettingsScreen', () => ({
  SettingsScreen: (props: { onBack: () => void }) => <button onClick={props.onBack}>Back</button>,
}))
vi.mock('../features/bots/BotsScreen', () => ({
  BotsScreen: (props: { onOpen: (id: string) => void }) => (
    <button onClick={() => props.onOpen('bot_1')}>Bot list</button>
  ),
}))
vi.mock('../features/search/SearchScreen', () => ({
  SearchScreen: (props: { onOpen: (id: string) => void }) => (
    <button onClick={() => props.onOpen('sess_found')}>Result</button>
  ),
}))
vi.mock('../features/new/NewChatScreen', () => ({
  NewChatScreen: (props: { onOpen: (id: string) => void }) => (
    <button onClick={() => props.onOpen('sess_new')}>Create</button>
  ),
}))
vi.mock('../features/session/SessionScreen', () => ({
  SessionScreen: (props: { sessionId: string; onBack: () => void }) => (
    <>
      <button onClick={props.onBack}>Leave {props.sessionId}</button>
      <OpensAFile sessionId={props.sessionId} />
    </>
  ),
}))
vi.mock('../features/media/FileScreen', () => ({
  FileScreen: (props: { opened: { path: string }; onBack: () => void }) => (
    <button onClick={props.onBack}>Close {props.opened.path}</button>
  ),
}))
// Fetched ahead of time by the shell; what they draw is not looked at here.
vi.mock('../features/session/Conversation', () => ({}))
vi.mock('../features/bots/BotPanels', () => ({}))
vi.mock('../features/usage/UsageSheet', () => ({}))

function OpensAFile({ sessionId }: { sessionId: string }) {
  const open = useContext(OpenFileContext)
  return <button onClick={() => open?.({ sessionId, path: 'out/plan.pdf' })}>Plan</button>
}

beforeEach(() => history.replaceState(null, '', '/'))
afterEach(cleanup)

describe('navigation', () => {
  it('pushes settings over the list and returns with the system back', async () => {
    render(<AppShell />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect(location.search).toBe('?view=settings')
    fireEvent.click(await screen.findByRole('button', { name: 'Back' }))
    await waitFor(() => expect(location.search).toBe(''))
    expect(screen.getByText('Desk')).toBeTruthy()
  })

  it('pushes a session over the list and returns with the system back', async () => {
    render(<AppShell />)
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Leave sess_1' }))
    expect(await screen.findByText('Desk')).toBeTruthy()
  })

  it('goes home from a session opened by a link, which has nothing behind it', async () => {
    history.replaceState(null, '', '/?session=sess_9')
    render(<AppShell />)
    fireEvent.click(await screen.findByRole('button', { name: 'Leave sess_9' }))
    await waitFor(() => expect(location.search).toBe(''))
    expect(screen.getByText('Desk')).toBeTruthy()
  })

  it('replaces the new chat with the session it creates, so back reaches the list', async () => {
    render(<AppShell />)
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }))
    expect(location.search).toBe('?view=new')
    fireEvent.click(await screen.findByRole('button', { name: 'Create' }))
    expect(location.search).toBe('?session=sess_new')
    fireEvent.click(await screen.findByRole('button', { name: 'Leave sess_new' }))
    await waitFor(() => expect(location.search).toBe(''))
    expect(screen.getByText('Desk')).toBeTruthy()
  })

  it('moves between Home and Bots from the bar, and out of a screen with its own back', async () => {
    render(<AppShell />)
    fireEvent.click(screen.getByRole('button', { name: 'Bots' }))
    expect(location.search).toBe('?view=bots')
    expect(await screen.findByText('Bot list')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))
    await waitFor(() => expect(location.search).toBe(''))
  })

  it('opens a search result over the search it came from', async () => {
    render(<AppShell />)
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    fireEvent.click(await screen.findByText('Result'))
    fireEvent.click(await screen.findByRole('button', { name: 'Leave sess_found' }))
    await waitFor(() => expect(location.search).toBe('?view=search'))
    expect(screen.getByText('Result')).toBeTruthy()
  })

  it('opens a shared file over its chat, keeps it out of the address, and comes back', async () => {
    render(<AppShell />)
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Plan' }))
    const close = await screen.findByRole('button', { name: 'Close out/plan.pdf' })
    expect(location.search).toBe('?session=sess_1')
    fireEvent.click(close)
    await waitFor(() => expect(screen.queryByText('Close out/plan.pdf')).toBeNull())
    expect(screen.getByRole('button', { name: 'Leave sess_1' })).toBeTruthy()
    expect(location.search).toBe('?session=sess_1')
  })

  it('lands on the list from a link to a tab that no longer exists', () => {
    history.replaceState(null, '', '/?view=projects')
    render(<AppShell />)
    expect(screen.getByText('Desk')).toBeTruthy()
  })
})
