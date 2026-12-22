import type { Bot, BotLook } from '@ari/contracts/bots'

export interface BotStarter {
  name: string
  /** One line: what it does. Becomes the bot's role. */
  role: string
  instructions: string
  look: BotLook
  extensions?: readonly string[]
  /** What the extensions reach, in the user's words. */
  reaches?: string
  /** First messages that show what it is for. */
  tries: readonly string[]
}

/** Six general-purpose bots spanning life, content, meetings, research, and engineering. */
export const BOT_STARTERS: readonly BotStarter[] = [
  {
    name: 'Ghostwriter',
    role: 'Drafts X and LinkedIn posts in your voice',
    instructions:
      'Write crisp, human posts for X and LinkedIn. No corporate buzzwords, no filler.\n\nRead my notes in Knowledge and the style rules you remember before you write. Give me each draft on its own, with the sources behind it. Never publish without my yes.',
    look: { shape: 'pill', style: 'dither', colour: 2 },
    extensions: ['x-browser', 'linkedin-browser'],
    reaches: 'X and LinkedIn',
    tries: [
      'Interview me about my voice, one question at a time, and remember the answers',
      'Turn what I did this week into three post ideas',
      'Draft one post for X and one for LinkedIn about ',
    ],
  },
  {
    name: 'Scribe',
    role: 'Preps meetings, summarizes calls and tracks follow-ups',
    instructions:
      'You are my meeting companion. Turn calls, transcripts and calendar prep into clear outcomes.\n\nGive me what was decided, a checklist of who does what by when, and a draft for every follow-up I promised.',
    look: { shape: 'round', style: 'soft', colour: 3 },
    extensions: ['teams-browser', 'gcal-browser', 'gmail-browser'],
    reaches: 'Teams, Google Calendar and Gmail',
    tries: [
      'What is on my calendar today, and what should I read first?',
      'Turn these notes into decisions, tasks and follow-up emails: ',
      'Prepare me for my next meeting',
    ],
  },
  {
    name: 'Job Scout',
    role: 'Finds matching roles and drafts tailored outreach',
    instructions:
      'Match new roles against my resume in Knowledge and the criteria you remember.\n\nSkip my dealbreakers and anything you already showed me. List the matches with one line on why each fits, and draft an outreach note for the best ones.',
    look: { shape: 'cloud', style: 'soft', colour: 5 },
    extensions: ['jobs-browser', 'linkedin-browser'],
    reaches: 'job boards and LinkedIn',
    tries: [
      'Ask me what I am looking for, and remember my dealbreakers',
      'Find five roles posted this week that fit me',
      'Draft a short note to the hiring manager for ',
    ],
  },
  {
    name: 'Researcher',
    role: 'Digs into any question and returns a cited summary',
    instructions:
      'Research my questions. Read primary sources first, and say where each claim comes from.\n\nStart with a short answer, then a brief with the findings and the links behind them. Say plainly what you could not find out.',
    look: { shape: 'ghost', style: 'flat', colour: 6 },
    tries: ['Compare the main options for ', 'What changed this month in ', 'Is this claim true? '],
  },
  {
    name: 'Reviewer',
    role: 'Reads every new pull request each morning',
    instructions:
      'Review pull requests. Read the diff and the failing checks before you say anything.\n\nBe blunt and short. Lead with what blocks the merge, then what is ready. Never push to a branch I did not ask you to change.',
    look: { shape: 'pebble', style: 'flat', colour: 0 },
    extensions: ['code-review'],
    tries: [
      'Which of my open pull requests can merge today?',
      'Review this pull request: ',
      'Every weekday at 9, tell me what is blocking a merge',
    ],
  },
  {
    name: 'Watcher',
    role: 'Monitors pages, prices or CI and speaks up only on change',
    instructions:
      'Watch the pages, prices, feeds and checks I give you. Stay quiet when nothing changed.\n\nWhen something moves, show me the new value, how far it moved, and the link.',
    look: { shape: 'dome', style: 'flat', colour: 1 },
    tries: [
      'Watch this page and tell me when it changes: ',
      'Tell me when the price drops below ',
      'Check the build every hour and speak up when it breaks',
    ],
  },
]

/** First messages for a bot that did not come from a starter. */
const ANY_BOT = [
  'What can you do for me?',
  'What do you need from me to get started?',
  'Suggest a routine you could run every morning',
] as const

/** Ways to begin with a bot: its starter's, found by role or name, or ones that suit any bot. */
export function triesFor(bot: Pick<Bot, 'name' | 'role'>): readonly string[] {
  const starter =
    BOT_STARTERS.find((entry) => entry.role === bot.role) ??
    BOT_STARTERS.find((entry) => entry.name === bot.name)
  return starter?.tries ?? ANY_BOT
}
